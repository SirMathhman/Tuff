import type { Expression, Statement } from "../ast.ts";
import {
  annotationPinnedTag,
  collapseTag,
  isRefAnnotation,
  tagOf,
} from "../kinds.ts";
import { emittedName } from "../namespace.ts";
import { createCheckEmission } from "./check-emission.ts";
import type { FnDecls, TagEnv } from "./emission-env.ts";
import {
  fnFrames,
  fnLookup,
  objectGetters,
  tagLookup,
} from "./emission-env.ts";
import {
  binaryTier,
  guardStatementStart,
  TIERS,
  wrapIfLooser,
} from "./precedence.ts";
import { outBindingNames } from "./view-scan.ts";

// The statement-list emitter, injected from the emitter: a block
// expression's IIFE reaches the statement emission through it — the
// injection that breaks the expression ↔ statement cycle without an
// import, the discipline the check emission's factory set.
type StatementListEmitter = (
  statements: Statement[],
  lastReturns: boolean,
  env: TagEnv,
  fns: FnDecls
) => string;

// The dispatcher the emitter reaches: the expression, the environment,
// the function map, the slot's minimum tier, and — at a statement start,
// where a bare brace would read as a block — the flag the object
// literals' parens stand on.
type ExpressionDispatcher = (
  expression: Expression,
  env: TagEnv,
  fns: FnDecls,
  minTier: number,
  statementStart?: boolean
) => string;

/**
 * Creates the expression emission over the statement-list emitter
 * injected: the flat exhaustive dispatcher every expression kind's case
 * hangs from, with the reference-box reads the equality and index cases
 * reach through. The dispatcher injects itself into the check emission
 * the is and pattern-is cases reach — the wiring the emitter's own EOF
 * used to stand — and the statement emission reaches back through the
 * injected list emitter, keeping the emit family acyclic.
 * @param emitStatements - the statement-list emitter, injected from the
 * emitter
 * @returns the expression dispatcher
 */
export function createExpressionEmission(
  emitStatements: StatementListEmitter
): ExpressionDispatcher {
  function emitExpression(
    expression: Expression,
    env: TagEnv,
    fns: FnDecls,
    minTier: number,
    statementStart = false
  ): string {
    switch (expression.kind) {
      case "number":
      case "boolean":
        return expression.text;
      case "character":
        return String(expression.char.codePointAt(0));
      case "string":
        // The lexer already unescaped the text; JSON.stringify escapes it
        // for the emitted JavaScript — quotes, backslashes, and control
        // characters all come out valid.
        return JSON.stringify(expression.text);
      case "identifier": {
        // The bare this reads the scope view the emission built; the
        // parser's desugars mean the only name-"this" identifiers reaching
        // emission are the bare form and global.this — the flag sends the
        // explicit form to $global, the program view reference no
        // function-local view shadows. A qualified name — a namespaced
        // fn's path — emits as the identifier the path maps to, the name
        // its declaration emits under. An object's name emits its getter
        // call: the record is the one cached instance the getter builds
        // on first use.
        if (expression.name === "this") {
          return expression.global ? "$global" : "$this";
        }
        // A binding the environment carries shadows the name: the
        // emission routes object names by name and the checker resolves
        // innermost-first, and every scope-introducing construct copies
        // the environment while an object's name is never set in it — so
        // the environment's keys mirror the checker's innermost
        // resolution, and a shadowed object name emits as its binding.
        if (env.has(expression.name)) return emittedName(expression.name);
        const objectGetter = objectGetters.get(expression.name);
        if (objectGetter !== undefined) return `${objectGetter}()`;
        return emittedName(expression.name);
      }
      case "namedView": {
        // X.this inside an out fn member of X reads X's record: the
        // record the member belongs to — the same lazy getters the
        // record fn returns, inlined where the member stands, so the
        // out bindings are read live through the closure. Everywhere
        // else X.this reads the named function's view: a top-level
        // function carries no list, and the undefined list reads the
        // program's view through $global — the name no function-local
        // shadow reaches. A nested function's stamped list emits the
        // same lazy-getter object its own view uses, resolved where
        // the reference stands. The getter object's parens stand only
        // at a statement start, where a bare brace reads as a block.
        // An object's record: the getter call — the one cached instance,
        // wherever the form stands, inside a member or outside it.
        if (
          expression.viewOf !== undefined &&
          expression.viewOf.kind === "object"
        ) {
          return `${objectGetters.get(expression.viewOf.name)}()`;
        }
        const memberRecord = fnFrames[fnFrames.length - 1]?.memberRecord;
        if (
          expression.viewOf !== undefined &&
          expression.viewOf === memberRecord
        ) {
          return guardStatementStart(
            `{ ${outBindingNames(expression.viewOf.body)
              .map((name) => `get ${name}() { return ${name} }`)
              .join(", ")} }`,
            statementStart
          );
        }
        const names = expression.viewOf?.viewNames;
        if (names === undefined) return "$global";
        return guardStatementStart(
          `{ ${names
            .map((name) => `get ${name}() { return ${name} }`)
            .join(", ")} }`,
          statementStart
        );
      }
      case "borrow": {
        const operand = emitExpression(
          expression.operand,
          env,
          fns,
          TIERS.assignment
        );
        // A mutable reference aliases its variable: reads and writes
        // through it reach the variable itself. The getter's return and
        // the setter's target take the operand bare — the rule flags
        // parens around them in every position.
        const object = expression.mutable
          ? `{ get value() { return ${operand} }, set value(next) { ${operand} = next } }`
          : `{ value: ${operand} }`;
        return guardStatementStart(object, statementStart);
      }
      case "deref":
        return `${emitExpression(
          expression.operand,
          env,
          fns,
          TIERS.postfix
        )}.value`;
      case "unary":
        return wrapIfLooser(
          `${expression.op}${emitExpression(
            expression.operand,
            env,
            fns,
            TIERS.unary
          )}`,
          TIERS.unary,
          minTier
        );
      case "binary": {
        // The left operand wraps only below the operator's tier; the
        // right one one tier tighter — a same-tier right operand needs
        // the parens for associativity, and the rule never flags them.
        const tier = binaryTier(expression.op);
        // An equality whose operands are both references reads their
        // pointees: a reference's value is its box, and two boxes are
        // never the same object, so a box comparison would answer false
        // for every borrow pair — one record compared with itself
        // included. The pointee comparison is the identity the reference
        // asks: one value, one record. A mixed comparison — one side
        // not a reference — keeps the box reading.
        if (
          (expression.op === "==" || expression.op === "!=") &&
          isReferenceObject(expression.left, env) &&
          isReferenceObject(expression.right, env)
        ) {
          const leftPointee = pointeeText(expression.left, env, fns, tier);
          const rightPointee = pointeeText(expression.right, env, fns, tier + 1);
          return wrapIfLooser(
            `${leftPointee} ${expression.op} ${rightPointee}`,
            tier,
            minTier
          );
        }
        const left = emitExpression(expression.left, env, fns, tier);
        const right = emitExpression(expression.right, env, fns, tier + 1);
        return wrapIfLooser(`${left} ${expression.op} ${right}`, tier, minTier);
      }
      case "assign": {
        const target = emitExpression(
          expression.target,
          env,
          fns,
          TIERS.postfix
        );
        const value = emitExpression(
          expression.value,
          env,
          fns,
          TIERS.assignment
        );
        // A plain-variable assignment updates the binding's tag to the
        // value's, unless a specific integer annotation pins it; assignment
        // through a reference (*y = v) cannot reach the aliased variable's
        // tag, a disclosed limitation.
        if (expression.target.kind === "identifier") {
          const binding = env.get(expression.target.name);
          if (binding !== undefined && binding.pinnedTag === undefined) {
            binding.tag = collapseTag(
              tagOf(expression.value, tagLookup(env), fnLookup(fns))
            );
          }
          // A function value carried through assignment rebinds the
          // name's callable tracking, mirroring the checker's binding
          // update: the assigned function's callable replaces it, and
          // anything else leaves the name without one.
          if (
            expression.value.kind === "identifier" &&
            fns.has(expression.value.name)
          ) {
            fns.set(expression.target.name, {
              returnType: fns.get(expression.value.name)?.returnType,
            });
          } else {
            fns.delete(expression.target.name);
          }
        }
        return wrapIfLooser(`${target} = ${value}`, TIERS.assignment, minTier);
      }
      case "call":
        return wrapIfLooser(
          `${emitExpression(
            expression.callee,
            env,
            fns,
            TIERS.postfix
          )}(${expression.args
            .map((arg) => emitExpression(arg, env, fns, TIERS.assignment))
            .join(", ")})`,
          TIERS.postfix,
          minTier
        );
      case "member":
        return wrapIfLooser(
          `${emitExpression(
            expression.object,
            env,
            fns,
            TIERS.postfix
          )}.${expression.property}`,
          TIERS.postfix,
          minTier
        );
      case "index": {
        const object = emitExpression(
          expression.object,
          env,
          fns,
          TIERS.postfix
        );
        const index = emitExpression(
          expression.index,
          env,
          fns,
          TIERS.assignment
        );
        // Indexing through a reference reads its pointee: the box is
        // dereferenced so the index reaches the value it points at — an
        // array in the pointer-to-array case.
        const base = isReferenceObject(expression.object, env)
          ? `${object}.value`
          : object;
        return wrapIfLooser(`${base}[${index}]`, TIERS.postfix, minTier);
      }
      case "array":
        return `[${expression.elements
          .map((element) =>
            emitExpression(element, env, fns, TIERS.assignment)
          )
          .join(", ")}]`;
      case "structLiteral":
        // A struct value is a plain JavaScript object carrying a hidden
        // name brand, so `is Name` is exact. The $struct key cannot
        // collide with a Tuff field name: Tuff identifiers cannot contain
        // '$'. The literal's parens stand only at a statement start,
        // where a bare brace reads as a block.
        return guardStatementStart(
          `{ $struct : "${expression.name}", ${expression.fields
            .map(
              (field) =>
                `${field.name} : ${emitExpression(
                  field.value,
                  env,
                  fns,
                  TIERS.assignment
                )}`
            )
            .join(", ")} }`,
          statementStart
        );
      case "if": {
        // A pattern is-check's condition takes the desugaring below; a
        // plain condition sits one tier above the conditional — a nested
        // conditional there needs its parens; the branches take the
        // conditional bare, its right-associativity making the nesting
        // parse the same.
        const condition = expression.condition;
        if (condition.kind === "is" && condition.pattern !== undefined) {
          return checkEmission.emitPatternIsIf(
            expression,
            condition,
            condition.pattern,
            env,
            fns
          );
        }
        return wrapIfLooser(
          `${emitExpression(
            condition,
            env,
            fns,
            TIERS.or
          )} ? ${emitExpression(
            expression.then,
            env,
            fns,
            TIERS.conditional
          )} : ${emitExpression(
            expression.alternative,
            env,
            fns,
            TIERS.conditional
          )}`,
          TIERS.conditional,
          minTier
        );
      }
      case "match": {
        // The scrutinee is evaluated once and bound to $match — a name no
        // Tuff identifier can collide with; the first matching case wins.
        // The checker guarantees a matching case exists: a _ case, or
        // patterns covering every value — a boolean scrutinee's true and
        // false, or struct cases covering every member of the scrutinee's
        // annotation. The emitted IIFE wraps itself — the rule spares IIFE
        // parens in every position — each arm's body stands in a return,
        // bare to the sequence tier, and a literal pattern a right
        // operand of ===.
        const arms = expression.cases.map((clause) => {
          if (clause.pattern.kind === "structCase") {
            // A struct case's arm decides by the struct's brand as the
            // is-check's does, and the success path declares each binding
            // from $match's field before the body stands.
            const target = clause.pattern.type;
            if (typeof target === "string" || target.kind !== "structType") {
              // The checker admits a struct case only on a struct target;
              // this arm is unreachable.
              const body = emitExpression(clause.body, env, fns, TIERS.sequence);
              return `if (false) { return ${body}; }`;
            }
            const inner: TagEnv = new Map(env);
            const declarations: string[] = [];
            for (const field of clause.pattern.fields) {
              const pinned = annotationPinnedTag(field.fieldType);
              inner.set(field.binding, {
                tag: pinned,
                borrowedFrom: undefined,
                pinnedTag: pinned,
                isRef: isRefAnnotation(field.fieldType),
              });
              declarations.push(
                `const ${field.binding} = $match.${field.name};`
              );
            }
            const body = emitExpression(clause.body, inner, fns, TIERS.sequence);
            declarations.push(`return ${body};`);
            return `if (typeof $match === "object" && $match !== null && !Array.isArray($match) && $match.$struct === "${target.name}") { ${declarations.join(" ")} }`;
          }
          const body = emitExpression(clause.body, env, fns, TIERS.sequence);
          if (clause.pattern.kind === "wildcard") return `return ${body};`;
          return `if ($match === ${emitExpression(
            clause.pattern,
            env,
            fns,
            TIERS.comparison + 1
          )}) return ${body};`;
        });
        return `(function () { const $match = ${emitExpression(
          expression.scrutinee,
          env,
          fns,
          TIERS.assignment
        )}; ${arms.join(" ")} }())`;
      }
      case "is":
        // The is check's form decides its tier — a comma sequence, a
        // typeof comparison, a call, an IIFE — so emitIsCheck wraps the
        // finished text itself.
        return checkEmission.emitIsCheck(expression, env, fns, minTier);
      case "blockExpr": {
        // A block expression's value is its final expression's value; its
        // bindings stay inside the expression. The IIFE wraps itself —
        // the rule spares IIFE parens in every position.
        const inner: TagEnv = new Map(env);
        return `(function () { ${emitStatements(expression.statements, true, inner, fns)} }())`;
      }
    }
  }

  // Whether an expression's value is a reference box: a name the
  // environment records as a reference, or a borrow expression, which
  // always produces one. An index through such a value auto-derefs.
  function isReferenceObject(expression: Expression, env: TagEnv): boolean {
    if (expression.kind === "borrow") return true;
    if (expression.kind === "identifier") {
      return env.get(expression.name)?.isRef === true;
    }
    return false;
  }

  // The pointee text of a reference operand under an equality that reads
  // through: a borrow's pointee is the expression it borrows, emitted
  // bare — the box the emission would build reads no more than its
  // operand — and a reference-recorded name's pointee is the box's value
  // member, read at the postfix tier a member sits at.
  function pointeeText(
    expression: Expression,
    env: TagEnv,
    fns: FnDecls,
    minTier: number
  ): string {
    if (expression.kind === "borrow") {
      return emitExpression(expression.operand, env, fns, minTier);
    }
    return `${emitExpression(expression, env, fns, TIERS.postfix)}.value`;
  }

  // The runtime check emissions the is and pattern-is cases reach through:
  // the dispatcher injects itself as the emitter these checks recurse
  // through, the injection discipline that keeps the emit family acyclic.
  const checkEmission = createCheckEmission(emitExpression);

  return emitExpression;
}
