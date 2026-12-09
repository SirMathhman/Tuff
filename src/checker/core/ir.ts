import type { SourceSpan } from "../../diagnostic/diagnostic.ts";
import type {
  AstNode,
  BinaryNode,
  CompoundAssignNode,
  FunctionDeclNode,
  IsTypeNode,
  LambdaNode,
} from "../../parser/ast.ts";

/**
 * A storage location: a local (variable or temporary), dereferenced zero or more
 * times.
 */
export interface Place {
  /** The id of the local the path starts at. */
  local: number;
  /** How many references are followed from that local. */
  derefs: number;
}

/** Where the storage a reference points into belongs. */
export type RefOrigin = "caller" | "local";

/** Fields shared by every instruction. */
export interface InstructionBase {
  /** The source range that produced the instruction. */
  span: SourceSpan;
}

/** Reads or modifies a place without moving a reference. */
export interface AccessInstruction extends InstructionBase {
  /** The discriminant tag. */
  kind: "access";
  /** The place accessed. */
  place: Place;
  /** Whether the place is modified. */
  write: boolean;
}

/** Creates a reference to a local. */
export interface BorrowInstruction extends InstructionBase {
  /** The discriminant tag. */
  kind: "borrow";
  /** The temporary receiving the reference. */
  dst: number;
  /** The local being borrowed. */
  target: number;
  /** Whether the reference is '&mut'. */
  mutable: boolean;
}

/** Copies or moves a reference out of a place into a temporary. */
export interface LoadInstruction extends InstructionBase {
  /** The discriminant tag. */
  kind: "load";
  /** The temporary receiving the reference. */
  dst: number;
  /** The place holding the reference. */
  src: Place;
  /** Whether the source local becomes unusable. */
  move: boolean;
}

/** Writes a value into a place. */
export interface StoreInstruction extends InstructionBase {
  /** The discriminant tag. */
  kind: "store";
  /** The place written. */
  dest: Place;
  /** The temporary holding the stored reference, if the value is a reference. */
  src?: number;
}

/** Ends the lifetime of a local at the end of its scope. */
export interface DropInstruction extends InstructionBase {
  /** The discriminant tag. */
  kind: "drop";
  /** The local going out of scope. */
  local: number;
}

/** An operation relevant to borrow checking. */
export type Instruction =
  AccessInstruction | BorrowInstruction | LoadInstruction | StoreInstruction | DropInstruction;

/** A straight-line run of instructions in the control-flow graph. */
export interface FlowBlock {
  /** The instructions in execution order. */
  instructions: Instruction[];
  /** Indices of the blocks that can run next. */
  successors: number[];
}

/** A program lowered for borrow checking. Block 0 is the entry. */
export interface FlowGraph {
  /** The basic blocks. */
  blocks: FlowBlock[];
  /** Names of the locals, indexed by id. */
  names: string[];
}

/**
 * A checker's complete output: the lowered graph plus the statically folded
 * facts later stages consume. Facts live here, never written back onto parsed
 * nodes, so each stage owns only its own output.
 */
export interface CheckedProgram {
  /** The flow graph handed to borrow checking. */
  graph: FlowGraph;
  /** The statically folded result of each 'is' test, keyed by its node. */
  folded: Map<IsTypeNode, boolean>;
  /** Every declared function, keyed by its unique name. */
  functions: ReadonlyMap<string, FunctionDeclNode>;
  /** The indexed and length-read bases whose storage is a borrowed array's
   * cell, keyed by their node: emission steps through them once. */
  borrowedBases: Set<AstNode>;
  /** The field-read bases whose value is a string, keyed by their node:
   * their '.length' counts code points. */
  stringBases: Set<AstNode>;
  /** The division sites that compute in float width — a float-typed binary
   * or compound assignment, keyed by their node: evaluation and emission both
   * compute their quotients without truncating. */
  floatDivision: Set<BinaryNode | CompoundAssignNode>;
  /** The names each checked lambda body captures from the names around it,
   * keyed by its node: both strategies copy those bindings when the value is
   * created, so a capture reads the value the checker saw. */
  lambdaCaptures: Map<LambdaNode, readonly string[]>;
}
