export function executeTuff(tuffSource: string): number {
  const trimmed = tuffSource.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Invalid Tuff source: ${JSON.stringify(tuffSource)}`);
  }
  return Number(trimmed);
}
