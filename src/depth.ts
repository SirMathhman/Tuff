/** Maximum expression nesting depth allowed. */
export const MAX_DEPTH = 200;

/** Tracks recursion depth to prevent stack overflow on deeply nested expressions. */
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
