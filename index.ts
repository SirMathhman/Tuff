export function interpretTuff(tuffSource: string): number {
  const digits = /^(\d+)$/.exec(tuffSource)?.[1];
  if (digits === undefined) {
    throw new Error(
      `invalid Tuff source: expected an integer literal, got ${JSON.stringify(tuffSource)}`,
    );
  }
  return Number(digits);
}
