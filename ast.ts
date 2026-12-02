// The syntax tree that parse.ts builds and evaluate.ts runs. Nodes hold no values: whether a name is
// bound, or which kind a value has, is decided when the tree is evaluated.
import type { ProjectError } from "./errors.ts";
import type { Operand, TypeName } from "./operations.ts";

// An array literal. Each element is an expression or a nested array literal.
export type ArrayNode = { readonly kind: "array"; readonly elements: readonly (ArrayNode | Expr)[] };

// A '&' or '&mut' reference to the named variable.
export type ReferenceNode = { readonly kind: "reference"; readonly name: string; readonly mutable: boolean };

// One case of a match: an integer or boolean pattern, or '_' for any value, and the expression it yields.
export type MatchCase = { readonly pattern: Operand | "_"; readonly body: Expr };

// The static type of each node that needs a runtime check: the arithmetic results and the assignments the checker typed.
export type TypeMap = Map<object, TypeName>;

export type Expr =
  | { readonly kind: "literal"; readonly value: Operand; readonly suffix: TypeName | undefined }
  | { readonly kind: "variable"; readonly name: string }
  | { readonly kind: "index"; readonly name: string; readonly indexes: readonly Expr[] }
  | { readonly kind: "dereference"; readonly name: string }
  | { readonly kind: "unary"; readonly operator: "-" | "!"; readonly operand: Expr }
  | { readonly kind: "binary"; readonly operator: string; readonly left: Expr; readonly right: Expr }
  | { readonly kind: "logical"; readonly operator: "&&" | "||"; readonly left: Expr; readonly right: Expr }
  | { readonly kind: "block"; readonly block: ValueBlock }
  | { readonly kind: "if"; readonly condition: Expr; readonly then: Expr; readonly otherwise: Expr }
  | { readonly kind: "match"; readonly subject: Expr; readonly cases: readonly MatchCase[] }
  | { readonly kind: "loop"; readonly body: LoopBody }
  // A program that ends without its final expression. It fails when evaluated, after its statements run.
  | { readonly kind: "missing"; readonly error: ProjectError };

// A block that yields a value: its statements, then the expression whose value it is.
export type ValueBlock = { readonly statements: readonly Stmt[]; readonly result: Expr };

// The body of a loop: its statements, then an optional expression that is evaluated and its value discarded.
export type LoopBody = { readonly statements: readonly Stmt[]; readonly trailing: Expr | undefined };

export type Stmt =
  | { readonly kind: "let"; readonly name: string; readonly mutable: boolean; readonly annotation: TypeName | undefined; readonly init: ArrayNode | ReferenceNode | Expr }
  | { readonly kind: "assign"; readonly name: string; readonly throughReference: boolean; readonly indexes: readonly Expr[]; readonly value: ArrayNode | Expr }
  | { readonly kind: "break"; readonly value: Expr | undefined }
  | { readonly kind: "block"; readonly statements: readonly Stmt[] }
  | { readonly kind: "if"; readonly condition: Expr; readonly then: Stmt; readonly otherwise: Stmt | undefined }
  | { readonly kind: "while"; readonly condition: Expr; readonly body: Stmt };
