export type AstNode =
  | { kind: "literal"; value: number }
  | { kind: "unary"; operator: "-"; operand: AstNode }
  | { kind: "binary"; operator: "+" | "-" | "*" | "/" | "%"; left: AstNode; right: AstNode };
