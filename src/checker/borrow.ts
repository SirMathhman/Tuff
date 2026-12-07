import { Err, Ok, type Result } from "../result.ts";
import { diagnostic, type Diagnostic } from "../diagnostic/diagnostic.ts";
import type { FlowBlock, FlowGraph, Instruction, Place } from "./ir.ts";

/** What each local holds at a program point. */
interface State {
  /** Loans held by each local, encoded by loanKey. */
  loans: Map<number, Set<string>>;
  /** Locals whose '&mut' reference has been moved away. */
  moved: Set<number>;
}

/**
 * Encodes a loan.
 * @param target - The borrowed local.
 * @param mutable - Whether the borrow is mutable.
 * @returns The loan key.
 */
function loanKey(target: number, mutable: boolean): string {
  return `${mutable ? "m" : "s"}${target}`;
}

/**
 * Reads the borrowed local out of a loan key.
 * @param loan - The loan key.
 * @returns The borrowed local.
 */
function loanTarget(loan: string): number {
  return Number(loan.slice(1));
}

/**
 * Lists the locals an instruction reads.
 * @param instruction - The instruction.
 * @returns The used local ids.
 */
function uses(instruction: Instruction): number[] {
  switch (instruction.kind) {
    case "access":
      return [instruction.place.local];
    case "borrow":
      return [instruction.target];
    case "load":
      return [instruction.src.local];
    case "store": {
      const through = instruction.dest.derefs > 0 ? [instruction.dest.local] : [];
      return instruction.src === undefined ? through : [...through, instruction.src];
    }
    case "drop":
      return [];
  }
}

/**
 * Finds the local an instruction overwrites completely.
 * @param instruction - The instruction.
 * @returns The defined local, if any.
 */
function definition(instruction: Instruction): number | undefined {
  switch (instruction.kind) {
    case "borrow":
    case "load":
      return instruction.dst;
    case "store":
      return instruction.dest.derefs === 0 ? instruction.dest.local : undefined;
    case "drop":
      return instruction.local;
    case "access":
      return undefined;
  }
}

/**
 * Computes, for every instruction, which locals may still be read from it on.
 * @param blocks - The flow graph blocks.
 * @returns Live sets indexed by block and instruction.
 */
function liveness(blocks: FlowBlock[]): Set<number>[][] {
  const entry = blocks.map(() => new Set<number>());
  const live: Set<number>[][] = blocks.map(() => []);
  let changed = true;
  while (changed) {
    changed = false;
    for (let b = blocks.length - 1; b >= 0; b--) {
      const block = blocks[b]!;
      let after = new Set(block.successors.flatMap((next) => [...entry[next]!]));
      for (let i = block.instructions.length - 1; i >= 0; i--) {
        const instruction = block.instructions[i]!;
        const before = new Set(after);
        const defined = definition(instruction);
        if (defined !== undefined) before.delete(defined);
        for (const local of uses(instruction)) before.add(local);
        live[b]![i] = before;
        after = before;
      }
      if (after.size !== entry[b]!.size) {
        entry[b] = after;
        changed = true;
      }
    }
  }
  return live;
}

/**
 * Collects the loans held by a set of locals.
 * @param state - The current state.
 * @param locals - The holding locals.
 * @returns The union of their loans.
 */
function heldBy(state: State, locals: Iterable<number>): Set<string> {
  const held = new Set<string>();
  for (const local of locals) {
    for (const loan of state.loans.get(local) ?? []) held.add(loan);
  }
  return held;
}

/**
 * Finds the locals a place may refer to.
 * @param state - The current state.
 * @param place - The place.
 * @returns The possible target locals.
 */
function targets(state: State, place: Place): Set<number> {
  let current = new Set([place.local]);
  for (let hop = 0; hop < place.derefs; hop++) {
    current = new Set([...heldBy(state, current)].map(loanTarget));
  }
  return current;
}

/**
 * Applies a store to the state.
 * @param state - The state to update.
 * @param dest - The written place.
 * @param src - The temporary holding a stored reference.
 */
function store(state: State, dest: Place, src: number | undefined): void {
  const value = heldBy(state, src === undefined ? [] : [src]);
  const slots = targets(state, dest);
  for (const slot of slots) {
    const kept = slots.size > 1 ? heldBy(state, [slot]) : [];
    state.loans.set(slot, new Set([...kept, ...value]));
    state.moved.delete(slot);
  }
}

/**
 * Applies an instruction's effect to the state.
 * @param state - The state to update.
 * @param instruction - The instruction.
 */
function transfer(state: State, instruction: Instruction): void {
  switch (instruction.kind) {
    case "borrow":
      state.loans.set(instruction.dst, new Set([loanKey(instruction.target, instruction.mutable)]));
      break;
    case "load":
      state.loans.set(instruction.dst, heldBy(state, targets(state, instruction.src)));
      if (instruction.move) {
        state.loans.delete(instruction.src.local);
        state.moved.add(instruction.src.local);
      }
      break;
    case "store":
      store(state, instruction.dest, instruction.src);
      break;
    case "drop":
      state.loans.delete(instruction.local);
      state.moved.delete(instruction.local);
      break;
    case "access":
      break;
  }
}

/**
 * Finds every loan reachable from the live locals, following references to references.
 * @param state - The current state.
 * @param live - The locals that may still be read.
 * @returns The loans still in force.
 */
function liveLoans(state: State, live: Set<number>): Set<string> {
  const seen = new Set(live);
  const loans = new Set<string>();
  for (const local of seen) {
    for (const loan of state.loans.get(local) ?? []) {
      loans.add(loan);
      seen.add(loanTarget(loan));
    }
  }
  return loans;
}

/**
 * Describes how an instruction touches a local, for conflict detection.
 * @param instruction - The instruction.
 * @returns The local and whether the access excludes shared borrows.
 */
function accessOf(instruction: Instruction): Access {
  switch (instruction.kind) {
    case "access":
      return { local: instruction.place.local, write: instruction.write };
    case "borrow":
      return { local: instruction.target, write: instruction.mutable };
    case "load":
      return { local: instruction.src.local, write: instruction.move };
    case "store":
      return { local: instruction.dest.local, write: true };
    case "drop":
      return { local: instruction.local, write: true };
  }
}

/** An access to a local. */
interface Access {
  /** The local touched. */
  local: number;
  /** Whether any live borrow conflicts, not only a mutable one. */
  write: boolean;
}

/**
 * Checks one instruction against the borrow rules.
 * @param graph - The flow graph, for names.
 * @param state - The state before the instruction.
 * @param instruction - The instruction.
 * @param live - The locals live at the instruction.
 * @returns A diagnostic if a rule is broken.
 */
function violation(
  graph: FlowGraph,
  state: State,
  instruction: Instruction,
  live: Set<number>,
): Diagnostic | undefined {
  const { span } = instruction;
  const moved = uses(instruction).find((local) => state.moved.has(local));
  if (moved !== undefined) {
    return diagnostic(
      `Use of moved reference '${graph.names[moved]}'`,
      "a '&mut' reference moves when it is passed on, leaving the source unusable",
      "use the new owner, or assign a new reference first",
      span,
    );
  }
  const { local, write } = accessOf(instruction);
  const loans = liveLoans(state, live);
  const conflict = loans.has(loanKey(local, true)) || (write && loans.has(loanKey(local, false)));
  if (!conflict) return undefined;
  const name = graph.names[local]!;
  if (instruction.kind === "drop") {
    return diagnostic(
      `Borrowed variable '${name}' does not live long enough`,
      "a reference to it is still used after its scope ends",
      "declare it in the outer scope",
      span,
    );
  }
  return diagnostic(
    `Borrow conflict on '${name}'`,
    "it is accessed while a reference that is used later excludes this access",
    "finish using the earlier reference first; only one '&mut', or any number of '&', may be live",
    span,
  );
}

/**
 * Merges a state into a block's entry state.
 * @param into - The entry state to grow.
 * @param from - The incoming state.
 * @returns True if the entry state changed.
 */
function merge(into: State, from: State): boolean {
  let changed = false;
  for (const [local, loans] of from.loans) {
    const existing = into.loans.get(local) ?? new Set<string>();
    for (const loan of loans) {
      if (!existing.has(loan)) {
        existing.add(loan);
        changed = true;
      }
    }
    into.loans.set(local, existing);
  }
  for (const local of from.moved) {
    if (!into.moved.has(local)) {
      into.moved.add(local);
      changed = true;
    }
  }
  return changed;
}

/**
 * Copies a state.
 * @param state - The state.
 * @returns An independent copy.
 */
function clone(state: State): State {
  const loans = new Map([...state.loans].map(([local, held]) => [local, new Set(held)]));
  return { loans, moved: new Set(state.moved) };
}

/**
 * Computes the state on entry to each reachable block.
 * @param blocks - The flow graph blocks.
 * @returns Entry states indexed by block.
 */
function entryStates(blocks: FlowBlock[]): State[] {
  const states: State[] = [{ loans: new Map(), moved: new Set() }];
  const pending = [0];
  while (pending.length > 0) {
    const index = pending.pop()!;
    const state = clone(states[index]!);
    for (const instruction of blocks[index]!.instructions) transfer(state, instruction);
    for (const next of blocks[index]!.successors) {
      if (!states[next]) {
        states[next] = clone(state);
        pending.push(next);
      } else if (merge(states[next], state)) {
        pending.push(next);
      }
    }
  }
  return states;
}

/**
 * Enforces the borrow rules: one '&mut' or any number of '&', borrows ending at
 * their last use, no reference outliving its target, and no use after a move.
 * @param graph - The lowered program.
 * @returns Success or the first violation.
 */
export function borrowCheck(graph: FlowGraph): Result<undefined, Diagnostic> {
  const live = liveness(graph.blocks);
  const states = entryStates(graph.blocks);
  for (const [b, block] of graph.blocks.entries()) {
    const state = clone(states[b]!);
    for (const [i, instruction] of block.instructions.entries()) {
      const error = violation(graph, state, instruction, live[b]![i]!);
      if (error) return Err(error);
      transfer(state, instruction);
    }
  }
  return Ok(undefined);
}
