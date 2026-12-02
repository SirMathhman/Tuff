import { err, ok, type Result } from "./result.ts";
import type { ProjectError } from "./errors.ts";

export function interpretTuff(tuffSource: string): Result<number, ProjectError> {
  if (!/^\s*-?\d+(?:\s*[+*-]\s*\d+)*\s*$/.test(tuffSource)) {
    return err({
      what: `Unsupported Tuff source: ${JSON.stringify(tuffSource)}`,
      where: "index.ts: interpretTuff",
      why: "Tuff source must be integer literals joined by '+', '-' or '*', such as 1, 1 + 2 or 2 * 3 - 4, with optional whitespace.",
      how: 'Pass a string of integers joined by "+", "-" or "*", e.g. interpretTuff("2 * 3 - 4").',
    });
  }
  return ok(evaluate(tuffSource.match(/\d+|[+*-]/g) ?? []));
}

// Evaluates validated tokens with '*' binding tighter than '+' and '-'.
// A leading '-' is a sign on the first term; every other '-' is subtraction.
function evaluate(tokens: string[]): number {
  let total = 0;
  let sign = 1;
  let i = 0;
  if (tokens[0] === "-") {
    sign = -1;
    i = 1;
  }
  while (i < tokens.length) {
    let product = Number(tokens[i]);
    i++;
    while (tokens[i] === "*") {
      product *= Number(tokens[i + 1]);
      i += 2;
    }
    total += sign * product;
    if (i < tokens.length) {
      sign = tokens[i] === "+" ? 1 : -1;
      i++;
    }
  }
  return total;
}
