import { Ok, type Result } from "../result.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import type { FunctionDeclNode, ProgramNode } from "../parser/ast.ts";
import { createContext, newLocal } from "./core/context.ts";
import type { CheckedProgram } from "./core/ir.ts";
import { checkSequence } from "./statements/flow.ts";
import { collectFunctions, lowerFunction } from "./declarations/functions.ts";
import { collectTypeAliases, validateTypeAliases } from "./declarations/aliases.ts";
import { collectElementDemands } from "./declarations/demands.ts";
import { inferReturnTypes } from "./declarations/infer.ts";
import { collectStructs } from "./declarations/structs.ts";
import { fail, failCoded } from "./core/shared.ts";
import { STRING_HANDLE } from "./core/types.ts";
import { checkNode, literalCore } from "./dispatch.ts";

/**
 * Type checks a program and lowers it to a flow graph for borrow checking,
 * together with the statically folded facts later stages consume. Function
 * bodies are collected and lowered into their own graph regions first, so
 * calls resolve in any order and recursion reuses the existing region.
 * @param program - The parsed program.
 * @returns The checked program or the first type error.
 */
export function typecheck(program: ProgramNode): Result<CheckedProgram, Diagnostic> {
  const context = createContext();
  // Aliases register before anything reads an annotation: signatures and
  // struct fields expand them, and recursive definitions are rejected before
  // any expansion runs. Their own targets resolve against the struct registry
  // once structs are collected.
  const aliases = collectTypeAliases(context, program);
  if (!aliases.ok) return aliases;
  // Structs register before function signatures are declared: a signature may
  // name a struct, and its gate reads the registry to tell a crossing plain
  // struct from a generic one. Struct collection itself reads no function.
  const structs = collectStructs(context, program);
  if (!structs.ok) return structs;
  const collected = collectFunctions(context, program);
  if (!collected.ok) return collected;
  const validated = validateTypeAliases(context);
  if (!validated.ok) return validated;
  // Unannotated array literals adopt widths demanded by later annotated
  // declarations, so the demands are collected before anything is checked.
  collectElementDemands(context, program);
  // The builtin 'args' is an immutable slice of string handles. Its length is
  // a run-time fact — the host leads with the placeholder program name before
  // the passed arguments — so it carries no static length, and its indices
  // need a proving guard like any other slice. Its storage is the bare argv
  // array rather than a borrowed cell, so indexing it records no stepped base.
  context.declarations.builtinArgs = {
    local: newLocal(context, "args"),
    type: { kind: "slice", mutable: false, element: STRING_HANDLE },
    mutable: false,
  };
  const inferred = inferReturnTypes(
    [...context.declarations.functions.values()],
    literalCore,
    context.declarations.structs,
    context.declarations.aliases,
    context.declarations.arrayDemands,
    context.declarations.builtinArgs,
  );
  if (!inferred.ok) return inferred;
  for (const sig of context.declarations.functions.values()) {
    const lowered = lowerFunction(context, sig, literalCore);
    if (!lowered.ok) return lowered;
  }
  const result = checkSequence(context, program, checkNode);
  if (!result.ok) return result;
  if (result.value.type.kind === "ref") {
    return fail(
      "Expected a numeric value, got a reference",
      "a program's result is its exit code",
      "dereference it with '*'",
      program.body.at(-1)!.span,
    );
  }
  if (result.value.type.kind === "array") {
    return failCoded(
      "type.arrayUnsupported",
      "Expected a numeric value, got an array",
      "a program's result is its exit code",
      "end the program with a number, like an element read 'xs[0]'",
      program.body.at(-1)!.span,
    );
  }
  if (result.value.type.kind === "slice") {
    return fail(
      "Expected a numeric value, got a slice",
      "a program's result is its exit code",
      "end the program with a number, like an element read 'slice[0]'",
      program.body.at(-1)!.span,
    );
  }
  if (result.value.type.kind === "struct") {
    return fail(
      "Expected a numeric value, got a struct",
      "a program's result is its exit code",
      "end the program with a number, like a field read 'pt.x'",
      program.body.at(-1)!.span,
    );
  }
  if (result.value.type.kind === "tuple") {
    return fail(
      "Expected a numeric value, got a tuple",
      "a program's result is its exit code",
      "end the program with a number, like an element read 't.0'",
      program.body.at(-1)!.span,
    );
  }
  if (result.value.type.kind === "fn") {
    return fail(
      "Expected a numeric value, got a function",
      "a program's result is its exit code",
      "end the program with a number, like a call result 'add(1, 2)'",
      program.body.at(-1)!.span,
    );
  }
  const functions = new Map<string, FunctionDeclNode>();
  for (const sig of context.declarations.functions.values()) functions.set(sig.node.name, sig.node);
  return Ok({
    graph: context.graph,
    folded: context.folded,
    functions,
    borrowedBases: context.borrowedBases,
    stringBases: context.stringBases,
    floatDivision: context.floatDivision,
    lambdaCaptures: context.lambdaCaptures,
  });
}
