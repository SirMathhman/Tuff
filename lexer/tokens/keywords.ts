/** The reserved word that starts a declaration. */
export interface LetToken {
  /** Discriminant for let tokens. */
  kind: "let";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The reserved word that makes a declared name assignable. */
export interface MutToken {
  /** Discriminant for mut tokens. */
  kind: "mut";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts a conditional expression. */
export interface IfToken {
  /** Discriminant for if tokens. */
  kind: "if";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that introduces the branch a conditional takes when its condition is false. */
export interface ElseToken {
  /** Discriminant for else tokens. */
  kind: "else";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts a while loop. */
export interface WhileToken {
  /** Discriminant for while tokens. */
  kind: "while";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts a function declaration. */
export interface FnToken {
  /** Discriminant for fn tokens. */
  kind: "fn";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts a struct declaration. */
export interface StructToken {
  /** Discriminant for struct tokens. */
  kind: "struct";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/**
 *
 */
export interface MatchToken {
  /** Discriminant for match tokens. */
  kind: "match";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts one case of a match. */
export interface CaseToken {
  /** Discriminant for case tokens. */
  kind: "case";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts an enum declaration. */
export interface EnumToken {
  /** Discriminant for enum tokens. */
  kind: "enum";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that marks a top-level let declaration as an export of its module. */
export interface OutToken {
  /** Discriminant for out tokens. */
  kind: "out";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that tests a value against a type, as in x is I32. */
export interface IsToken {
  /** Discriminant for is tokens. */
  kind: "is";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that starts a type alias declaration, as in type Foo = I32;. */
export interface TypeToken {
  /** Discriminant for type tokens. */
  kind: "type";
  /** Zero-based index where the keyword starts. */
  position: number;
}

/** The keyword that reads a name in scope, excluding imported modules, as in this.x. */
export interface ThisToken {
  /** Discriminant for this tokens. */
  kind: "this";
  /** Zero-based index where the keyword starts. */
  position: number;
}
