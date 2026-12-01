import {
  typeNameToTuffType,
  type IntWidth,
  type PrimitiveTuffType,
} from "./ast.ts";

/**
 * The inclusive two's-complement range for a signedness/bit-width pair.
 *
 * @param signed - Whether the width holds negative values.
 * @param bits - The bit width.
 * @returns `[min, max]` for that width.
 * @purpose Shared by every range lookup so the bounds are computed in one place.
 */
function rangeFor(signed: boolean, bits: number): [number, number] {
  if (signed) {
    const half = Math.pow(2, bits - 1);
    return [-half, half - 1];
  }
  return [0, Math.pow(2, bits) - 1];
}

/**
 * The signedness and bit width of each primitive integer type.
 *
 * @purpose The single source of truth for integer ranges; plain `int` is a 32-bit signed value and `bool` carries a filler entry required by the record type.
 */
const TYPE_SPECS: Record<PrimitiveTuffType, [boolean, number]> = {
  int: [true, 32],
  bool: [true, 0],
  u8: [false, 8],
  u16: [false, 16],
  u32: [false, 32],
  u64: [false, 64],
  i8: [true, 8],
  i16: [true, 16],
  i32: [true, 32],
  i64: [true, 64],
};

/**
 * The inclusive numeric range a primitive integer type can hold.
 *
 * @param type - An integer type (plain `int` or a fixed-width width).
 * @returns `[min, max]` for the type's two's-complement range.
 * @purpose Gives {@link widenInt} the exact bounds of each width so it can find the narrowest type that holds both operands.
 */
export function intRange(type: PrimitiveTuffType): [number, number] {
  return rangeFor(...TYPE_SPECS[type]);
}

/**
 * The inclusive numeric range a fixed-width literal width can hold.
 *
 * @param width - The width name (`U8`, `I16`, ...).
 * @returns `[min, max]` for that width.
 * @purpose Gives the parser the exact bounds to reject an out-of-range suffixed literal at parse time.
 */
export function intWidthRange(width: IntWidth): [number, number] {
  return intRange(typeNameToTuffType[width]);
}

/**
 * Reports whether a primitive type is an unsigned fixed-width integer.
 *
 * @param type - The type to check.
 * @returns True when `type` is `u8`, `u16`, `u32`, or `u64`.
 * @purpose Lets unary negation reject unsigned widths, whose range cannot hold a negative value.
 */
export function isUnsignedInt(type: PrimitiveTuffType): boolean {
  return type === "u8" || type === "u16" || type === "u32" || type === "u64";
}

/**
 * Every integer type, used to search for a common supertype when widening.
 *
 * @purpose The candidate set {@link widenInt} searches for the narrowest type that holds both operands.
 */
const INT_TYPES: PrimitiveTuffType[] = [
  "u8",
  "u16",
  "u32",
  "u64",
  "i8",
  "i16",
  "i32",
  "int",
  "i64",
];

/**
 * Widens two integer types to the result type of an arithmetic operation.
 *
 * @param left - One integer type.
 * @param right - The other integer type.
 * @returns The widened type, or null when no common type exists (`u64` and `i64`).
 * @purpose Implements the confirmed widening rule: same type stays; a plain `int` adopts a suffixed operand's width; otherwise the narrowest type whose range contains both is chosen (larger width for same sign, next wider signed for mixed sign).
 */
export function widenInt(
  left: PrimitiveTuffType,
  right: PrimitiveTuffType,
): PrimitiveTuffType | null {
  if (left === right) {
    return left;
  }
  // A plain int adopts the suffixed side's width.
  if (left === "int") {
    return right;
  }
  if (right === "int") {
    return left;
  }
  const [lMin, lMax] = intRange(left);
  const [rMin, rMax] = intRange(right);
  let best: PrimitiveTuffType | null = null;
  let bestSize = Infinity;
  for (const candidate of INT_TYPES) {
    const [cMin, cMax] = intRange(candidate);
    if (cMin <= lMin && cMin <= rMin && cMax >= lMax && cMax >= rMax) {
      const size = cMax - cMin;
      if (size < bestSize) {
        best = candidate;
        bestSize = size;
      }
    }
  }
  return best;
}
