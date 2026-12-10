import type {
  Expression,
  MutRefType,
  SharedRefType,
  Statement,
  Tag,
  TypeName,
} from "./ast.ts";
import { collapseTag, INTEGER_RANGES, specificTagOf, tagOf } from "./kinds.ts";

// The tag environment: each binding contributes its own tag, the variable
// it borrows when its initializer was a borrow of a variable, and the tag
// a specific integer annotation pins it to, if any. Scope-introducing
// constructs (blocks, block expressions, loop bodies) copy the
// environment, so their bindings stay inside; an assignment mutates the
// shared binding, which is correct — assignment updates the binding
// itself.
interface TaggedBinding {
  tag: Tag | undefined;
  borrowedFrom: string | undefined;
  pinnedTag: Tag | undefined;
}

type TagEnv = Map<string, TaggedBinding>;

// The name-to-tag lookup tagOf takes, over the emitter's environment.
function tagLookup(env: TagEnv): (name: string) => Tag | undefined {
  return (name) => env.get(name)?.tag;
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
};

// The check for one reference level's pointee, at the property path that
// reaches it: a type name uses the type table, or a tag known at compile
// time decides it; a nested reference type recurses with the deeper path.
// Paths below the outermost binding are pure property chains of a box,
// so nested levels inline their box check without a binding of their own.
function pointeeCheckAt(
  pointee: TypeName | MutRefType | SharedRefType,
  path: string,
  pointeeTag: Tag | undefined
): string {
  if (typeof pointee === "string") {
    if (pointeeTag !== undefined) {
      return tagSatisfies(pointeeTag, pointee) ? "true" : "false";
    }
    return TYPE_CHECKS[pointee](path);
  }
  const comparison = pointee.kind === "mutRefType" ? "===" : "!==";
  return `(typeof ${path} === "object" && ${path} !== null && typeof Object.getOwnPropertyDescriptor(${path}, "value")?.get ${comparison} "function" && ${pointeeCheckAt(
    pointee.pointee,
    `${path}.value`,
    undefined
  )})`;
}

// A reference-type check: the outermost box must be a non-null object
// with an accessor on "value" for a mutable box or a data property for a
// shared snapshot box, and its pointee must satisfy the inner type. The
// operand can carry side effects, so the outermost level binds it once in
// an IIFE; nested levels read pure property paths of that binding. This
// is the one place the box shapes the emitter produces are relied on;
// the borrow emission and these checks must stay in step.
function refTypeCheck(
  operand: string,
  type: MutRefType | SharedRefType,
  pointeeTag: Tag | undefined
): string {
  const comparison = type.kind === "mutRefType" ? "===" : "!==";
  const inner = pointeeCheckAt(type.pointee, "$is.value", pointeeTag);
  return `(function () { const $is = ${operand}; if (typeof $is !== "object" || $is === null) return false; const $desc = Object.getOwnPropertyDescriptor($is, "value"); return $desc !== undefined && typeof $desc.get ${comparison} "function" && ${inner} }())`;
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
  return emitStatements(statements, true, new Map());
}

function emitStatements(
  statements: Statement[],
  lastReturns: boolean,
  env: TagEnv
): string {
  const parts: string[] = [];
  statements.forEach((statement, index) => {
    const isFinal = lastReturns && index === statements.length - 1;
    parts.push(emitStatement(statement, isFinal, env));
  });
  return parts.join("\n");
}

function emitStatement(
  statement: Statement,
  isFinal: boolean,
  env: TagEnv
): string {
  if (statement.kind === "let") {
    // A specific integer annotation pins the binding's tag to the
    // annotation; every other annotation leaves the normal rule: the tag
    // collapses the initializer's — the generic Int becomes I32, and a
    // borrow leaves the binding untagged. A borrow of a variable also
    // records what it borrows, so a later reference check can decide its
    // pointee's tag at compile time.
    const pinned = specificTagOf(
      typeof statement.type === "string" ? statement.type : undefined
    );
    const tag = pinned ?? collapseTag(tagOf(statement.init, tagLookup(env)));
    const borrowedFrom =
      statement.init.kind === "borrow" &&
      statement.init.operand.kind === "identifier"
        ? statement.init.operand.name
        : undefined;
    env.set(statement.name, {
      tag: tag,
      borrowedFrom: borrowedFrom,
      pinnedTag: pinned,
    });
    return `let ${statement.name} = ${emitExpression(statement.init, env)};`;
  }
  if (statement.kind === "block") {
    // A block statement's value is discarded; its bindings stay inside.
    const inner: TagEnv = new Map(env);
    return `{ ${emitStatements(statement.statements, false, inner)} }`;
  }
  if (statement.kind === "while") {
    // The body is wrapped in braces so every body statement — including a
    // bare let — is a valid JS loop body; the loop contributes no value.
    // The body gets a copy of the environment so its bindings stay inside.
    return `while (${emitExpression(statement.condition, env)}) { ${emitStatement(
      statement.body,
      false,
      new Map(env)
    )} }`;
  }
  if (statement.kind === "fn") {
    // A function declaration emits a JavaScript function declaration;
    // JavaScript hoists it, so the function is available at every call
    // site. The body is emitted in an environment that starts from the
    // enclosing environment (so captured variables keep their tags) and
    // then overlays the parameters.
    const inner: TagEnv = new Map(env);
    for (const param of statement.params) {
      const pinned = specificTagOf(
        typeof param.type === "string" ? param.type : undefined
      );
      inner.set(param.name, {
        tag: pinned,
        borrowedFrom: undefined,
        pinnedTag: pinned,
      });
    }
    const body = emitExpression(statement.body, inner);
    const paramList = statement.params.map((param) => param.name).join(", ");
    return `function ${statement.name}(${paramList}) { return (${body}); }`;
  }
  const expression = emitExpression(statement.expression, env);
  return isFinal ? `return (${expression});` : `${expression};`;
}

function emitExpression(expression: Expression, env: TagEnv): string {
  switch (expression.kind) {
    case "number":
    case "boolean":
      return expression.text;
    case "character":
      return String(expression.char.codePointAt(0));
    case "identifier":
      return expression.name;
    case "borrow": {
      const operand = emitExpression(expression.operand, env);
      if (expression.mutable) {
        // A mutable reference aliases its variable: reads and writes
        // through it reach the variable itself.
        return `({ get value() { return (${operand}) }, set value(next) { (${operand}) = next } })`;
      }
      return `({ value: (${operand}) })`;
    }
    case "deref":
      return `(${emitExpression(expression.operand, env)}).value`;
    case "unary":
      return `(${expression.op}${emitExpression(expression.operand, env)})`;
    case "binary":
      return `(${emitExpression(expression.left, env)} ${expression.op} ${emitExpression(
        expression.right,
        env
      )})`;
    case "assign": {
      const target = emitExpression(expression.target, env);
      const value = emitExpression(expression.value, env);
      // A plain-variable assignment updates the binding's tag to the
      // value's, unless a specific integer annotation pins it; assignment
      // through a reference (*y = v) cannot reach the aliased variable's
      // tag, a disclosed limitation.
      if (expression.target.kind === "identifier") {
        const binding = env.get(expression.target.name);
        if (binding !== undefined && binding.pinnedTag === undefined) {
          binding.tag = collapseTag(tagOf(expression.value, tagLookup(env)));
        }
      }
      return `(${target} = ${value})`;
    }
    case "call":
      return `(${emitExpression(expression.callee, env)})(${expression.args
        .map((arg) => emitExpression(arg, env))
        .join(", ")})`;
    case "member":
      return `(${emitExpression(expression.object, env)}).${expression.property}`;
    case "index":
      return `(${emitExpression(expression.object, env)})[${emitExpression(
        expression.index,
        env
      )}]`;
    case "array":
      return `[${expression.elements
        .map((element) => emitExpression(element, env))
        .join(", ")}]`;
    case "if":
      return `(${emitExpression(expression.condition, env)} ? ${emitExpression(
        expression.then,
        env
      )} : ${emitExpression(expression.alternative, env)})`;
    case "match": {
      // The scrutinee is evaluated once and bound to $match — a name no
      // Tuff identifier can collide with; the first matching case wins.
      // The checker guarantees a matching case exists: a _ case, or
      // patterns covering every value of a boolean scrutinee.
      const arms = expression.cases.map((clause) => {
        const body = emitExpression(clause.body, env);
        if (clause.pattern.kind === "wildcard") return `return ${body};`;
        return `if ($match === ${emitExpression(
          clause.pattern,
          env
        )}) return ${body};`;
      });
      return `(function () { const $match = ${emitExpression(
        expression.scrutinee,
        env
      )}; ${arms.join(" ")} }())`;
    }
    case "is": {
      // A tag known at compile time decides the check: the operand is
      // then a pure literal, identifier, or literal arithmetic, safe to
      // drop in favor of the constant. An untagged operand satisfies no
      // suffixed type, and the comma form keeps its evaluation for side
      // effects. is Bool is always a shape check: booleans carry no tag.
      const operand = emitExpression(expression.operand, env);
      const type = expression.type;
      if (typeof type === "string") {
        if (type === "Bool") return `(${TYPE_CHECKS.Bool(operand)})`;
        const tag = tagOf(expression.operand, tagLookup(env));
        if (type === "Int") {
          return tag !== undefined
            ? "true"
            : `(${TYPE_CHECKS.Int(operand)})`;
        }
        if (tag === undefined) return `((${operand}), false)`;
        return collapseTag(tag) === type ? "true" : "false";
      }
      if (type.kind === "arrayType") {
        // When the operand is an array literal, its elements' tags can
        // decide the check at compile time: one element statically
        // outside the element type fails the whole array.
        if (expression.operand.kind === "array") {
          for (const element of expression.operand.elements) {
            const elementTag = tagOf(element, tagLookup(env));
            if (
              elementTag !== undefined &&
              !tagSatisfies(elementTag, type.element)
            ) {
              return `((${operand}), false)`;
            }
          }
        }
        // An array type reads the operand three times, so the IIFE binds
        // it once; $is and $element cannot collide with Tuff names.
        return `(function () { const $is = ${operand}; return Array.isArray($is) && $is.length === ${type.length} && $is.every(($element) => ${TYPE_CHECKS[type.element]("$element")}) }())`;
      }
      // A reference type: mutable boxes carry an accessor on value,
      // shared snapshot boxes a data property; the pointee is read
      // through .value either way. When the operand is a variable bound
      // to a borrow, the borrowed variable's current tag decides the
      // pointee at compile time; assignment through the reference (*y = v)
      // cannot update that tag, a disclosed limitation.
      let pointeeTag: Tag | undefined;
      if (expression.operand.kind === "identifier") {
        const binding = env.get(expression.operand.name);
        const borrowed = binding?.borrowedFrom;
        if (borrowed !== undefined) {
          pointeeTag = env.get(borrowed)?.tag;
        }
      }
      return refTypeCheck(operand, type, pointeeTag);
    }
    case "blockExpr": {
      // A block expression's value is its final expression's value; its
      // bindings stay inside the expression.
      const inner: TagEnv = new Map(env);
      return `(function () { ${emitStatements(expression.statements, true, inner)} }())`;
    }
  }
}