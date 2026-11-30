import type {
  Block,
  Expression,
  Program,
  Statement,
  StructDef,
} from "../ast.ts";
import type { CompOp } from "../ast.ts";
import {
  isTypeName,
  typeNameToTuffType,
  type PrimitiveTuffType,
  type TypeAnnotation,
} from "../ast.ts";
import { typeMismatchHint, type TuffError } from "../errors.ts";
import { isUnsignedInt, widenInt } from "../intwidth.ts";
import type { ErrResult, Result } from "../result.ts";
import { validateFieldAssign } from "./field-assign.ts";

/**
 * An array type: a homogeneous sequence of one element type.
 *
 * @purpose Carries the element type inferred from an array literal so indexing can yield it.
 */
interface ArrayType {
  kind: "array";
  element: TuffType;
  /** The declared length, present only when the array's type came from a `[Element; Length]` annotation. */
  length?: number;
}

/**
 * A struct type: a named user-defined record.
 *
 * @purpose Carries a struct's name so references, literals, and annotations can be compared by identity; the fields themselves live in the struct table.
 */
interface StructType {
  kind: "struct";
  name: string;
}

/**
 * The value types Tuff distinguishes.
 *
 * @purpose Lets validation infer each expression's type statically so type rules are checked before evaluation.
 */
export type TuffType = PrimitiveTuffType | ArrayType | StructType;

/**
 * Reports whether a type is an array type.
 *
 * @param type - The type to check.
 * @returns True when `type` is an {@link ArrayType}.
 * @purpose Narrows a {@link TuffType} to its array form without repeating the shape test.
 */
function isArrayType(type: TuffType): type is ArrayType {
  return typeof type === "object" && type.kind === "array";
}

/**
 * Reports whether a type is a struct type.
 *
 * @param type - The type to check.
 * @returns True when `type` is a {@link StructType}.
 * @purpose Narrows a {@link TuffType} to its struct form without repeating the shape test.
 */
export function isStructType(type: TuffType): type is StructType {
  return typeof type === "object" && type.kind === "struct";
}

/**
 * Reports whether a type is any integer type: plain `int` or a fixed-width width.
 *
 * @param type - The type to check.
 * @returns True when `type` names an integer value type.
 * @purpose Lets arithmetic, ordering comparisons, and indexing accept every integer width, not just plain `int`.
 */
function isIntType(type: TuffType): type is PrimitiveTuffType {
  return typeof type === "string" && type !== "bool";
}

/**
 * Renders a type for diagnostics.
 *
 * @param type - The type to render.
 * @returns A source-facing name: `int`, `bool`, a width such as `u8`, or `array<T>` for an array.
 * @purpose Gives error messages a readable name for every type, including nested arrays.
 */
export function formatType(type: TuffType): string {
  if (isArrayType(type)) {
    return type.length !== undefined
      ? `array<${formatType(type.element)}, ${type.length}>`
      : `array<${formatType(type.element)}>`;
  }
  if (isStructType(type)) {
    return type.name;
  }
  return type;
}

/**
 * Reports whether two types are identical.
 *
 * @param left - One type to compare.
 * @param right - The other type to compare.
 * @returns True when both types name the same value type, recursing into array element types and comparing declared array lengths exactly.
 * @purpose Answers "are these two types the same?" for every site that needs identity — branch agreement, assignment targets, comparison operands, and array-element homogeneity.
 */
export function typesEqual(left: TuffType, right: TuffType): boolean {
  if (isArrayType(left) && isArrayType(right)) {
    return (
      left.length === right.length && typesEqual(left.element, right.element)
    );
  }
  // Structs compare by name: two structs with identical fields but different
  // names are distinct types.
  if (isStructType(left) && isStructType(right)) {
    return left.name === right.name;
  }
  return left === right;
}

/**
 * Reports whether an actual type satisfies an expected annotation.
 *
 * @param actual - The type produced by an expression.
 * @param expected - The type declared by an annotation.
 * @returns True when `actual` may stand in for `expected`; a missing length on the actual side is a wildcard that matches any declared length, while two declared lengths must agree. A fixed-width integer satisfies plain `int` (it is a subtype), but plain `int` does not satisfy a narrower width.
 * @purpose Answers "does this initializer satisfy that annotation?" at the let-annotation check, where an inferred array literal (no length) must be accepted against a declared `[Element; Length]` and a suffixed literal against a plain `Int`.
 */
function typesSatisfy(actual: TuffType, expected: TuffType): boolean {
  if (isArrayType(actual) && isArrayType(expected)) {
    const lengthsMatch =
      actual.length === undefined ||
      expected.length === undefined ||
      actual.length === expected.length;
    return lengthsMatch && typesSatisfy(actual.element, expected.element);
  }
  if (isStructType(actual) && isStructType(expected)) {
    return actual.name === expected.name;
  }
  if (actual === expected) {
    return true;
  }
  // A fixed-width integer is a subtype of plain int; the reverse is not.
  return expected === "int" && isIntType(actual);
}

/**
 * Resolves a let annotation to its inferred type.
 *
 * @param annotation - The annotation parsed from source.
 * @returns The {@link TuffType} the initializer must match; an array annotation carries its declared length.
 * @purpose Gives the let check one place to turn either annotation form into a comparable type.
 */
function annotationToTuffType(annotation: TypeAnnotation): TuffType {
  if (typeof annotation === "string") {
    return typeNameToTuffType[annotation];
  }
  if ("element" in annotation) {
    return {
      kind: "array",
      element: typeNameToTuffType[annotation.element],
      length: annotation.length,
    };
  }
  return { kind: "struct", name: annotation.name };
}

/**
 * A variable's static properties during validation.
 *
 * @purpose Carries a variable's inferred type and whether it may be reassigned so references and assignment targets can be checked without executing anything.
 */
interface BindingInfo {
  type: TuffType;
  mutable: boolean;
}

/**
 * The binding table during validation.
 *
 * @purpose Maps variable names to their static properties so name resolution and type checking share one pass.
 */
export type BindingTable = Map<string, BindingInfo>;

/**
 * A function's signature as seen by calls.
 *
 * @purpose Carries each parameter's type and the declared return type so call sites can be checked argument-by-argument without evaluating the body.
 */
interface FunctionSignature {
  params: TuffType[];
  returnType: TuffType;
}

/**
 * The function table during validation.
 *
 * @purpose Maps function names to their signatures; collected in a pre-pass over every statement so recursion and forward calls resolve regardless of definition order.
 */
export type FunctionTable = Map<string, FunctionSignature>;

/**
 * A struct's fields as seen by literals and annotations.
 *
 * @purpose Carries each field's type so a literal can be checked field-by-field and a field access can yield its type.
 */
interface StructSignature {
  fields: Map<string, TuffType>;
  /** Field names declared `mut` in the definition; only these may be written. */
  mutableFields: Set<string>;
}

/**
 * The struct table during validation.
 *
 * @purpose Maps struct names to their fields; collected in a pre-pass over every statement so a body may use a struct defined later in the same body.
 */
export type StructTable = Map<string, StructSignature>;

/**
 * Validates a parsed program: every variable reference and assignment target must be declared beforehand and mutable when assigned, and every expression must respect the type rules.
 *
 * @param program - The program to validate.
 * @returns The same program on success, or a validate diagnostic at the first unresolved, non-mutable, or mistyped construct.
 * @purpose Catches name-related and type errors statically, before evaluation executes any arithmetic.
 */
export function validate(program: Program): Result<Program, TuffError> {
  const result = validateProgram(program, new Map(), new Map(), new Map());
  if (!result.ok) {
    return result;
  }
  return { ok: true, value: program };
}

/**
 * Validates each statement in order, then the trailing expression.
 *
 * @param program - The program body to validate.
 * @param bindings - The bindings visible at the start of the body.
 * @param functions - The signatures of functions defined in this body, collected up front so recursion and forward calls resolve.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Mirrors the evaluator's execution order so validation sees exactly the names evaluation would see.
 */
function validateProgram(
  program: Program,
  bindings: BindingTable,
  functions: FunctionTable,
  structs: StructTable,
): Result<TuffType | undefined, TuffError> {
  // A pre-pass registers every function signature and struct definition
  // before any statement is validated, so a body may call its own function
  // (recursion) or one defined later in the same body (forward call), and
  // use a struct defined later in the same body.
  for (const statement of program.statements) {
    if (statement.kind === "fn") {
      functions.set(statement.name, {
        params: statement.params.map((param) => typeNameToTuffType[param.type]),
        returnType: typeNameToTuffType[statement.returnType],
      });
    }
    if (statement.kind === "struct") {
      registerStruct(statement, structs);
    }
  }
  for (const statement of program.statements) {
    const result = validateStatement(statement, bindings, functions, structs);
    if (!result.ok) {
      return result;
    }
  }
  if (program.tail !== null) {
    return validateExpression(program.tail, bindings, functions, structs);
  }
  return { ok: true, value: undefined };
}

/**
 * Registers a struct definition in the struct table, resolving each field's
 * annotation to its inferred type.
 *
 * @param statement - The struct definition to register.
 * @param structs - The struct table to add it to.
 * @purpose Gives literals, annotations, and `is` checks one place to look up a struct's fields.
 */
function registerStruct(statement: StructDef, structs: StructTable): void {
  const fields = new Map<string, TuffType>();
  const mutableFields = new Set<string>();
  for (const field of statement.fields) {
    fields.set(field.name, annotationToTuffType(field.type));
    if (field.mutable) {
      mutableFields.add(field.name);
    }
  }
  structs.set(statement.name, { fields, mutableFields });
}

/**
 * Builds a validate diagnostic for a struct-related rule.
 *
 * @purpose Keeps the struct literal, field access, and annotation checks' error shapes identical.
 */
export function structError(
  message: string,
  position: number,
  hint: string,
): ErrResult<TuffError> {
  return { ok: false, error: { kind: "validate", message, position, hint } };
}

/**
 * Validates a single statement, updating the binding table when the statement declares a name.
 *
 * @param statement - The statement to validate.
 * @param bindings - The bindings visible at this point; mutated by `let` declarations.
 * @param functions - The signatures of functions in scope, for call checks.
 * @purpose Shares one statement rule between program bodies and if-statement branches so both read identically.
 */
function validateStatement(
  statement: Statement,
  bindings: BindingTable,
  functions: FunctionTable,
  structs: StructTable,
): Result<TuffType | undefined, TuffError> {
  if (statement.kind === "struct") {
    // The definition was registered by the pre-pass; declaring it here again
    // is a no-op that keeps the table consistent for nested bodies.
    registerStruct(statement, structs);
    return { ok: true, value: undefined };
  }
  if (statement.kind === "let") {
    const initializer = validateExpression(
      statement.initializer,
      bindings,
      functions,
      structs,
    );
    if (!initializer.ok) {
      return initializer;
    }
    // An annotation is a static constraint: the initializer must match it, and the binding takes the annotated type so a declared length travels with the name.
    let boundType = initializer.value;
    if (statement.annotation !== null) {
      // A struct annotation names a user-defined struct; an unknown name is
      // reported where the name appears, matching the primitive-name wording.
      if (
        typeof statement.annotation !== "string" &&
        !("element" in statement.annotation) &&
        !structs.has(statement.annotation.name)
      ) {
        return structError(
          "expected a type name after ':'",
          statement.annotation.position,
          "name the expected type: 'Int' or 'Bool'",
        );
      }
      const expected = annotationToTuffType(statement.annotation);
      if (!typesSatisfy(initializer.value, expected)) {
        return typeMismatch(
          initializer.value,
          expected,
          statement.position,
          "let annotation",
        );
      }
      boundType = expected;
    }
    bindings.set(statement.name, {
      type: boundType,
      mutable: statement.mutable,
    });
    return { ok: true, value: boundType };
  }
  if (statement.kind === "block") {
    const body = validateProgram(
      { statements: statement.statements, tail: statement.tail },
      bindings,
      functions,
      structs,
    );
    if (!body.ok) {
      return body;
    }
    return { ok: true, value: body.value };
  }
  if (statement.kind === "fn") {
    // The signature was registered by the pre-pass; here the body is checked
    // with the parameters bound, and its inferred type must satisfy the
    // declared return type.
    const paramBindings: BindingTable = new Map(bindings);
    for (const param of statement.params) {
      paramBindings.set(param.name, {
        type: typeNameToTuffType[param.type],
        mutable: false,
      });
    }
    const body = validateExpression(
      statement.body,
      paramBindings,
      functions,
      structs,
    );
    if (!body.ok) {
      return body;
    }
    const expected = typeNameToTuffType[statement.returnType];
    if (!typesSatisfy(body.value, expected)) {
      return typeMismatch(body.value, expected, statement.position, "return");
    }
    return { ok: true, value: undefined };
  }
  if (statement.kind === "if") {
    const elseBranch = statement.elseBranch;
    if (
      (statement.thenBranch.kind === "block" &&
        (elseBranch === null || elseBranch.kind === "block")) ||
      (statement.thenBranch.kind !== "block" && elseBranch === null)
    ) {
      // An if-statement: a block then-branch with an absent or block else
      // branch, or an expression then-branch with no else. Each branch is a
      // statement body, so neither needs to produce a value nor share a type.
      const condition = validateExpression(
        statement.condition,
        bindings,
        functions,
        structs,
      );
      if (!condition.ok) {
        return condition;
      }
      if (condition.value !== "bool") {
        return typeMismatch(
          condition.value,
          "bool",
          statement.position,
          "if condition",
        );
      }
      const thenBranch =
        statement.thenBranch.kind === "block"
          ? validateBlockBody(
              statement.thenBranch,
              bindings,
              functions,
              structs,
            )
          : validateExpression(
              statement.thenBranch,
              bindings,
              functions,
              structs,
            );
      if (!thenBranch.ok) {
        return thenBranch;
      }
      if (elseBranch !== null) {
        const validatedElse =
          elseBranch.kind === "block"
            ? validateBlockBody(elseBranch, bindings, functions, structs)
            : validateExpression(elseBranch, bindings, functions, structs);
        if (!validatedElse.ok) {
          return validatedElse;
        }
      }
      return { ok: true, value: undefined };
    }
    // Expression branches: this is an if-expression, so every branch must
    // yield a value. A block branch does so only when it ends in an
    // expression; flag a valueless one precisely instead of falling
    // through to the generic empty-program check.
    const valueless =
      statement.thenBranch.kind === "block" &&
      statement.thenBranch.tail === null
        ? statement.thenBranch
        : elseBranch !== null &&
            elseBranch.kind === "block" &&
            elseBranch.tail === null
          ? elseBranch
          : null;
    if (valueless !== null) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: "if-expression branch has no value",
          position: valueless.position,
          hint: "end the block with an expression, or make both branches blocks to use an if-statement",
        },
      };
    }
    return validateExpression(statement, bindings, functions, structs);
  }
  if (statement.kind === "while") {
    const condition = validateExpression(
      statement.condition,
      bindings,
      functions,
      structs,
    );
    if (!condition.ok) {
      return condition;
    }
    if (condition.value !== "bool") {
      return typeMismatch(
        condition.value,
        "bool",
        statement.position,
        "while condition",
      );
    }
    const body = validateStatement(
      statement.body,
      bindings,
      functions,
      structs,
    );
    if (!body.ok) {
      return body;
    }
    return { ok: true, value: undefined };
  }
  if (statement.kind === "field_assign") {
    return validateFieldAssign(statement, bindings, functions, structs);
  }
  const value = validateExpression(
    statement.value,
    bindings,
    functions,
    structs,
  );
  if (!value.ok) {
    return value;
  }
  const check = checkAssignmentTarget(
    statement.target.name,
    statement.position,
    value.value,
    bindings,
  );
  if (!check.ok) {
    return check;
  }
  return { ok: true, value: value.value };
}

/**
 * Validates a block's body as a statement sequence.
 *
 * @param block - The block whose body to validate.
 * @param bindings - The bindings visible at this point.
 * @param functions - The signatures of functions in scope, forwarded to the body.
 * @returns Ok on success, or the first validate diagnostic found.
 * @purpose Validates an if-statement's block branch as a statement body; mirrors the block-statement rule so both read identically.
 */
function validateBlockBody(
  block: Block,
  bindings: BindingTable,
  functions: FunctionTable,
  structs: StructTable,
): Result<TuffType | undefined, TuffError> {
  return validateProgram(
    { statements: block.statements, tail: block.tail },
    bindings,
    functions,
    structs,
  );
}

/**
 * Validates an expression, resolving every name it contains and inferring its type.
 *
 * @param expr - The expression to validate.
 * @param bindings - The bindings visible at this point.
 * @param functions - The signatures of functions in scope, for call checks.
 * @param structs - The definitions of structs in scope, for literals, field access, and `is` checks.
 * @returns The inferred type on success, or the first validate diagnostic found.
 * @purpose Walks the AST without computing values, checking references, assignment targets, and type rules.
 */
export function validateExpression(
  expr: Expression,
  bindings: BindingTable,
  functions: FunctionTable,
  structs: StructTable,
): Result<TuffType, TuffError> {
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
    const bound = bindings.get(expr.name);
    if (bound === undefined) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `undefined variable '${expr.name}'`,
          position: expr.position,
          hint: "declare it with 'let name = value' before using it",
        },
      };
    }
    return { ok: true, value: bound.type };
  }
  if (expr.kind === "call") {
    const signature = functions.get(expr.name);
    if (signature === undefined) {
      return {
        ok: false,
        error: {
          kind: "validate",
          message: `undefined function '${expr.name}'`,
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
          message: `${expr.name} takes ${signature.params.length} argument${signature.params.length === 1 ? "" : "s"}, got ${expr.args.length}`,
          position: expr.position,
          hint: "pass one argument per parameter",
        },
      };
    }
    for (let i = 0; i < expr.args.length; i += 1) {
      const arg = validateExpression(
        expr.args[i]!,
        bindings,
        functions,
        structs,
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
    const value = validateExpression(expr.value, bindings, functions, structs);
    if (!value.ok) {
      return value;
    }
    return checkAssignmentTarget(
      expr.target.name,
      expr.position,
      value.value,
      bindings,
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
        bindings,
        functions,
        structs,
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
      bindings,
      functions,
      structs,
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
    const index = validateExpression(expr.index, bindings, functions, structs);
    if (!index.ok) {
      return index;
    }
    if (!isIntType(index.value)) {
      return typeMismatch(index.value, "int", expr.position, "index");
    }
    return { ok: true, value: target.value.element };
  }
  if (expr.kind === "struct_literal") {
    const definition = structs.get(expr.name);
    if (definition === undefined) {
      return structError(
        `undefined struct '${expr.name}'`,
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
        bindings,
        functions,
        structs,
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
    return { ok: true, value: { kind: "struct", name: expr.name } };
  }
  if (expr.kind === "field") {
    const target = validateExpression(
      expr.target,
      bindings,
      functions,
      structs,
    );
    if (!target.ok) {
      return target;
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
      bindings,
      functions,
      structs,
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
      bindings,
      functions,
      structs,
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
    const left = validateExpression(expr.left, bindings, functions, structs);
    if (!left.ok) {
      return left;
    }
    const right = validateExpression(expr.right, bindings, functions, structs);
    if (!right.ok) {
      return right;
    }
    return checkComparison(expr.op, left.value, right.value, expr.position);
  }
  if (expr.kind === "type_check") {
    const operand = validateExpression(
      expr.operand,
      bindings,
      functions,
      structs,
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
    const left = validateExpression(expr.left, bindings, functions, structs);
    if (!left.ok) {
      return left;
    }
    if (left.value !== "bool") {
      return typeMismatch(left.value, "bool", expr.position);
    }
    const right = validateExpression(expr.right, bindings, functions, structs);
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
      bindings,
      functions,
      structs,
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
      bindings,
      functions,
      structs,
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
      bindings,
      functions,
      structs,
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
    const left = validateExpression(expr.left, bindings, functions, structs);
    if (!left.ok) {
      return left;
    }
    if (left.value !== "bool") {
      return typeMismatch(left.value, "bool", expr.position, "&&");
    }
    const right = validateExpression(expr.right, bindings, functions, structs);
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
      bindings,
      functions,
      structs,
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
        bindings,
        functions,
        structs,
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
  const left = validateExpression(expr.left, bindings, functions, structs);
  if (!left.ok) {
    return left;
  }
  if (!isIntType(left.value)) {
    return typeMismatch(left.value, "int", expr.position);
  }
  const right = validateExpression(expr.right, bindings, functions, structs);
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

/**
 * Checks that an assignment target is declared, mutable, and of the same type as the assigned value.
 *
 * @param name - The variable being assigned.
 * @param position - The source position of the assignment.
 * @param valueType - The inferred type of the assigned value.
 * @param bindings - The bindings visible at this point.
 * @returns Ok when the target is assignable, or a validate diagnostic.
 * @purpose Centralizes the defined-and-mutable-and-same-type rule so every assignment site shares one implementation.
 */
function checkAssignmentTarget(
  name: string,
  position: number,
  valueType: TuffType,
  bindings: BindingTable,
): Result<TuffType, TuffError> {
  const bound = bindings.get(name);
  if (bound === undefined) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `undefined variable '${name}'`,
        position,
        hint: "declare it with 'let name = value' before using it",
      },
    };
  }
  if (!bound.mutable) {
    return {
      ok: false,
      error: {
        kind: "validate",
        message: `variable '${name}' is not mutable`,
        position,
        hint: "declare it with 'let mut name = value' to allow reassignment",
      },
    };
  }
  if (!typesEqual(valueType, bound.type)) {
    return typeMismatch(valueType, bound.type, position);
  }
  return { ok: true, value: bound.type };
}

/**
 * Checks that a comparison's operands respect its type rule: ordering comparisons take integers, equality comparisons take two values of the same type.
 *
 * @param op - The comparison operator.
 * @param leftType - The inferred type of the left operand.
 * @param rightType - The inferred type of the right operand.
 * @param position - The source position of the comparison.
 * @returns Ok with the boolean result type, or a validate diagnostic.
 * @purpose Centralizes the comparison type rule so every comparison site shares one implementation.
 */
function checkComparison(
  op: CompOp,
  leftType: TuffType,
  rightType: TuffType,
  position: number,
): Result<TuffType, TuffError> {
  if (op === "==" || op === "!=") {
    // Equality compares any two integer widths against each other; otherwise
    // the two sides must name the same type.
    const bothInts = isIntType(leftType) && isIntType(rightType);
    if (!bothInts && !typesEqual(leftType, rightType)) {
      return typeMismatch(leftType, rightType, position, op);
    }
    return { ok: true, value: "bool" };
  }
  if (!isIntType(leftType)) {
    return typeMismatch(leftType, "int", position, op);
  }
  if (!isIntType(rightType)) {
    return typeMismatch(rightType, "int", position, op);
  }
  return { ok: true, value: "bool" };
}

/**
 * Builds a type-mismatch diagnostic for a value used where another type is required.
 *
 * @param actual - The type of the offending value.
 * @param expected - The type the context requires.
 * @param position - The source position of the offending expression.
 * @param context - An optional construct name to include in the hint.
 * @purpose Centralizes the type-rule wording so validation and evaluation read identically.
 */
export function typeMismatch(
  actual: TuffType,
  expected: TuffType,
  position: number,
  context?: string,
): ErrResult<TuffError> {
  const message = `type mismatch: got ${formatType(actual)}, expected ${formatType(expected)}`;
  return { ok: false, error: { kind: "validate", message, position, hint: typeMismatchHint(formatType(expected), context) } };
}
