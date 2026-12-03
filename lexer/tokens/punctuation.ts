/** A parenthesis used for grouping. */
export interface ParenToken {
  /** Discriminant for parenthesis tokens. */
  kind: "paren";
  /** The parenthesis character. */
  paren: "(" | ")";
  /** Zero-based index of the parenthesis. */
  position: number;
}

/** A brace used for grouping. */
export interface BraceToken {
  /** Discriminant for brace tokens. */
  kind: "brace";
  /** The brace character. */
  brace: "{" | "}";
  /** Zero-based index of the brace. */
  position: number;
}

/** The semicolon that ends a declaration. */
export interface SemicolonToken {
  /** Discriminant for semicolon tokens. */
  kind: "semicolon";
  /** Zero-based index of the semicolon. */
  position: number;
}

/** A square bracket, which opens or closes an array type, literal or index. */
export interface BracketToken {
  /** Discriminant for square bracket tokens. */
  kind: "bracket";
  /** The bracket character. */
  bracket: "[" | "]";
  /** Zero-based index of the bracket. */
  position: number;
}

/** The comma that separates the elements of an array literal. */
export interface CommaToken {
  /** Discriminant for comma tokens. */
  kind: "comma";
  /** Zero-based index of the comma. */
  position: number;
}

/** The colon that introduces a type annotation on a declaration. */
export interface ColonToken {
  /** Discriminant for colon tokens. */
  kind: "colon";
  /** Zero-based index of the colon. */
  position: number;
}
