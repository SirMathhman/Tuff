/** The keyword that tests a value against a type, as in x is I32. */
export interface IsToken {
  /** Discriminant for is tokens. */
  kind: "is";
  /** Zero-based index where the keyword starts. */
  position: number;
}
