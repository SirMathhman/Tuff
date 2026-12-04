/** An arithmetic operator. */
export interface OpToken {
  /** Discriminant for operator tokens. */
  kind: "op";
  /** The operator character. */
  op: "+" | "-" | "*" | "/";
  /** Zero-based index of the operator. */
  position: number;
}

/** The equals sign that separates a declared name from its value. */
export interface EqualsToken {
  /** Discriminant for equals tokens. */
  kind: "equals";
  /** Zero-based index of the equals sign. */
  position: number;
}

/** The compound assignment operators: `+=`, `-=`, `*=`, `/=`. */
export type CompoundOp = "+" | "-" | "*" | "/";

/** A compound assignment token, such as `+=`, `-=`, `*=` or `/=`. */
export interface CompoundAssignToken {
  /** Discriminant for compound assignment tokens. */
  kind: "compoundAssign";
  /** The operator the assignment applies. */
  op: CompoundOp;
  /** Zero-based index of the operator. */
  position: number;
}

/** The ampersand that starts a reference. */
export interface AmpersandToken {
  /** Discriminant for ampersand tokens. */
  kind: "ampersand";
  /** Zero-based index of the ampersand. */
  position: number;
}

/** A comparison operator. */
export interface CompareToken {
  /** Discriminant for comparison tokens. */
  kind: "compare";
  /** The comparison operator. */
  op: CompareOp;
  /** Zero-based index where the operator starts. */
  position: number;
}

/** A short-circuit logical operator. */
export interface LogicToken {
  /** Discriminant for logical tokens. */
  kind: "logic";
  /** The logical operator. */
  op: "&&" | "||";
  /** Zero-based index where the operator starts. */
  position: number;
}

/** The logical negation prefix. */
export interface NotToken {
  /** Discriminant for negation tokens. */
  kind: "not";
  /** Zero-based index of the exclamation mark. */
  position: number;
}

/** The dot that reads a field of a struct. */
export interface DotToken {
  /** Discriminant for dot tokens. */
  kind: "dot";
  /** Zero-based index of the dot. */
  position: number;
}

/** The arrow that separates a case pattern from its body. */
export interface ArrowToken {
  /** Discriminant for arrow tokens. */
  kind: "arrow";
  /** Zero-based index of the equals sign. */
  position: number;
}

/** The double colon that separates an enum name from one of its variants. */
export interface DoubleColonToken {
  /** Discriminant for double colon tokens. */
  kind: "doubleColon";
  /** Zero-based index of the first colon. */
  position: number;
}

/** A comparison operator. */
export type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=";
