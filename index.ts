/**
 * Interprets Tuff source code.
 * @param tuffSource The Tuff source code.
 * @returns The exit code.
 */
export function interpretTuff(tuffSource: string): number {
  return /^\d+$/.test(tuffSource) ? Number(tuffSource) : 0;
}
