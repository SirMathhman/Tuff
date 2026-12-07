export const MAX_DEPTH = 200;

export class DepthBudget {
  private depth = 0;

  enter(): boolean {
    this.depth++;
    return this.depth <= MAX_DEPTH;
  }

  exit(): void {
    this.depth--;
  }
}
