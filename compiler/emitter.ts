import type { Expression, Statement, TypeName } from "./ast.ts";
import { INTEGER_RANGES } from "./kinds.ts";

// A range check for one suffixed integer type. The check reads the
// operand three times, so the IIFE binds it once; $value cannot collide
// with a Tuff name, nor with the $is or $element a surrounding array or
// reference check binds when this check runs inside one.
function intCheck(operand: string, min: number, max: number): string {
  return `(function () { const $value = ${operand}; return Number.isInteger($value) && $value >= ${min} && $value <= ${max} }())`;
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
};

// A reference-type check: $is must be a non-null object with a "value"
// property — an accessor for a mutable box, a data property for a shared
// snapshot box — and its pointee must satisfy the inner type's check.
// This is the one place the box shapes the emitter produces are relied
// on; the borrow emission and these checks must stay in step.
function refTypeCheck(
  operand: string,
  pointee: TypeName,
  accessor: boolean
): string {
  const comparison = accessor ? "===" : "!==";
  return `(function () { const $is = ${operand}; if (typeof $is !== "object" || $is === null) return false; const $desc = Object.getOwnPropertyDescriptor($is, "value"); return $desc !== undefined && typeof $desc.get ${comparison} "function" && ${TYPE_CHECKS[pointee]("$is.value")} }())`;
}

/**
 * Emits the JavaScript function body for a checked Tuff program. The body
 * returns the program's value; references are boxed as `{ value }` objects
 * and dereferenced by reading `.value`.
 * @param statements - the checked statements
 * @returns the function body source
 */
export function emitProgram(statements: Statement[]): string {
  if (statements.length === 0) return "return 0";
  return emitStatements(statements, true);
}

function emitStatements(statements: Statement[], lastReturns: boolean): string {
  const parts: string[] = [];
  statements.forEach((statement, index) => {
    const isFinal = lastReturns && index === statements.length - 1;
    parts.push(emitStatement(statement, isFinal));
  });
  return parts.join("\n");
}

function emitStatement(statement: Statement, isFinal: boolean): string {
  if (statement.kind === "let") {
    return `let ${statement.name} = ${emitExpression(statement.init)};`;
  }
  if (statement.kind === "block") {
    // A block statement's value is discarded.
    return `{ ${emitStatements(statement.statements, false)} }`;
  }
  if (statement.kind === "while") {
    // The body is wrapped in braces so every body statement — including a
    // bare let — is a valid JS loop body; the loop contributes no value.
    return `while (${emitExpression(statement.condition)}) { ${emitStatement(
      statement.body,
      false
    )} }`;
  }
  const expression = emitExpression(statement.expression);
  return isFinal ? `return (${expression});` : `${expression};`;
}

function emitExpression(expression: Expression): string {
  switch (expression.kind) {
    case "number":
    case "boolean":
      return expression.text;
    case "character":
      return String(expression.char.codePointAt(0));
    case "identifier":
      return expression.name;
    case "borrow": {
      const operand = emitExpression(expression.operand);
      if (expression.mutable) {
        // A mutable reference aliases its variable: reads and writes
        // through it reach the variable itself.
        return `({ get value() { return (${operand}) }, set value(next) { (${operand}) = next } })`;
      }
      return `({ value: (${operand}) })`;
    }
    case "deref":
      return `(${emitExpression(expression.operand)}).value`;
    case "unary":
      return `(${expression.op}${emitExpression(expression.operand)})`;
    case "binary":
      return `(${emitExpression(expression.left)} ${expression.op} ${emitExpression(
        expression.right
      )})`;
    case "assign":
      // The checker rejects every assignment; this branch is unreachable.
      return `(${emitExpression(expression.target)} = ${emitExpression(
        expression.value
      )})`;
    case "call":
      return `(${emitExpression(expression.callee)})(${expression.args
        .map((arg) => emitExpression(arg))
        .join(", ")})`;
    case "member":
      return `(${emitExpression(expression.object)}).${expression.property}`;
    case "index":
      return `(${emitExpression(expression.object)})[${emitExpression(
        expression.index
      )}]`;
    case "array":
      return `[${expression.elements
        .map((element) => emitExpression(element))
        .join(", ")}]`;
    case "if":
      return `(${emitExpression(expression.condition)} ? ${emitExpression(
        expression.then
      )} : ${emitExpression(expression.alternative)})`;
    case "match": {
      // The scrutinee is evaluated once and bound to $match — a name no
      // Tuff identifier can collide with; the first matching case wins.
      // The checker guarantees a matching case exists: a _ case, or
      // patterns covering every value of a boolean scrutinee.
      const arms = expression.cases.map((clause) => {
        const body = emitExpression(clause.body);
        if (clause.pattern.kind === "wildcard") return `return ${body};`;
        return `if ($match === ${emitExpression(clause.pattern)}) return ${body};`;
      });
      return `(function () { const $match = ${emitExpression(
        expression.scrutinee
      )}; ${arms.join(" ")} }())`;
    }
    case "is": {
      // The type check is a runtime predicate on the operand's JS shape.
      const operand = emitExpression(expression.operand);
      const type = expression.type;
      if (typeof type === "string") {
        return `(${TYPE_CHECKS[type](operand)})`;
      }
      if (type.kind === "arrayType") {
        // An array type reads the operand three times, so the IIFE binds
        // it once; $is and $element cannot collide with Tuff names.
        return `(function () { const $is = ${operand}; return Array.isArray($is) && $is.length === ${type.length} && $is.every(($element) => ${TYPE_CHECKS[type.element]("$element")}) }())`;
      }
      // A reference type: mutable boxes carry an accessor on value,
      // shared snapshot boxes a data property; the pointee is read
      // through .value either way.
      return refTypeCheck(operand, type.pointee, type.kind === "mutRefType");
    }
    case "blockExpr":
      // A block expression's value is its final expression's value.
      return `(function () { ${emitStatements(expression.statements, true)} }())`;
  }
}