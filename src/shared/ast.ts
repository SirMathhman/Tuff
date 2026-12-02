// The syntax tree that parse.ts builds and evaluate.ts runs. Nodes hold no values: whether a name is
// bound, or which kind a value has, is decided when the tree is evaluated.
import type { ProjectError } from "./errors";
import { type Operand, type Ty, type TypeName } from "./types";

// An array literal. Each element is an expression or a nested array literal.
export type ArrayNode = { readonly kind: "array"; readonly elements: readonly (ArrayNode | Expr)[] };

// A '&' or '&mut' reference to the named variable.
export type ReferenceNode = { readonly kind: "reference"; readonly name: string; readonly mutable: boolean };

// A value written where a value is passed or returned: an array literal, a reference, or an expression. A call may
// yield any of these, and a variable there is read as it is, so a reference variable passes its reference on.
export type ValueNode = ArrayNode | ReferenceNode | Expr;

// A parameter of a function: its name and its type.
export type FnParam = { readonly name: string; readonly type: Ty };

// One case of a match: an integer or boolean pattern, or '_' for any value, and the expression it yields.
export type MatchCase = { readonly pattern: Operand | "_"; readonly body: Expr };

// The static type of each node that needs a runtime check: the arithmetic results and the assignments the checker typed.
export type TypeMap = Map<object, Ty>;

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
  | { readonly kind: "call"; readonly name: string; readonly args: readonly ValueNode[]; readonly fields: readonly string[] }
  | { readonly kind: "this" }
  // 'NAME.this': the struct of the body of the function NAME, from inside that body.
  | { readonly kind: "outerThis"; readonly name: string }
  // 'RECEIVER.NAME(ARGS)': calls the function NAME that is a member of the struct the receiver yields.
  | { readonly kind: "methodCall"; readonly receiver: Expr; readonly name: string; readonly args: readonly ValueNode[] }
  // A field read: a variable's field, then the fields inside it, e.g. pt.inner.x.
  | { readonly kind: "field"; readonly name: string; readonly fields: readonly string[] }
  // A struct built from its name and a value for each field, in any order.
  | { readonly kind: "structLiteral"; readonly name: string; readonly fields: readonly { readonly name: string; readonly value: ValueNode }[] }
  // A program that ends without its final expression. It fails when evaluated, after its statements run.
  | { readonly kind: "missing"; readonly error: ProjectError };

// A block that yields a value: its statements, then the expression whose value it is.
export type ValueBlock = { readonly statements: readonly Stmt[]; readonly result: Expr };

// The body of a loop: its statements, then an optional expression that is evaluated and its value discarded.
export type LoopBody = { readonly statements: readonly Stmt[]; readonly trailing: Expr | undefined };

export type Stmt =
  | { readonly kind: "let"; readonly name: string; readonly mutable: boolean; readonly annotation: Ty | undefined; readonly init: ArrayNode | ReferenceNode | Expr }
  | { readonly kind: "assign"; readonly name: string; readonly throughReference: boolean; readonly indexes: readonly Expr[]; readonly fields: readonly string[]; readonly value: ArrayNode | Expr }
  // A struct declaration: its name, and its fields in order. A field may be mut.
  | { readonly kind: "struct"; readonly name: string; readonly fields: readonly { readonly name: string; readonly type: Ty; readonly mutable: boolean }[] }
  | { readonly kind: "break"; readonly value: Expr | undefined }
  | { readonly kind: "block"; readonly statements: readonly Stmt[] }
  | { readonly kind: "if"; readonly condition: Expr; readonly then: Stmt; readonly otherwise: Stmt | undefined }
  | { readonly kind: "while"; readonly condition: Expr; readonly body: Stmt }
  | { readonly kind: "fn"; readonly name: string; readonly params: readonly FnParam[]; readonly returnType: Ty | undefined; readonly body: ValueNode };
