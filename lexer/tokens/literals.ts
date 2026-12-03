/**
 *
 */
export interface NumberToken {
  /** Discriminant for number tokens. */
  kind: "number";
  /** The integer value of the literal. */
  value: number;
  /** The type suffix, if the literal has one. */
  suffix?: NumSuffix;
  /** Zero-based index where the literal starts. */
  position: number;
}

/** A name that a let declaration binds or an expression refers to. */
export interface IdentifierToken {
  /** Discriminant for identifier tokens. */
  kind: "identifier";
  /** The name as written in the source. */
  name: string;
  /** Zero-based index where the name starts. */
  position: number;
}

/** A boolean literal, `true` or `false`. */
export interface BoolToken {
  /** Discriminant for boolean tokens. */
  kind: "bool";
  /** The value of the literal. */
  value: boolean;
  /** Zero-based index where the literal starts. */
  position: number;
}

/** A decimal integer literal. */
/** The type suffix a number literal may carry, such as the U8 in 100U8. */
export type NumSuffix = "U8" | "U16" | "U32" | "U64" | "I8" | "I16" | "I32" | "I64";
