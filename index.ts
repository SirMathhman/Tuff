export function interpretTuff(tuffSource: string): number {
  const trimmed = tuffSource.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Unsupported Tuff source: ${JSON.stringify(tuffSource)}`);
  }
  return Number(trimmed);
}
