/**
 * Every error in the project must explain itself with four criteria:
 * - what:  what the error is
 * - where: where it occurred (file and function)
 * - why:   why it is an error
 * - how:   how to fix it
 */
export type ProjectError = {
  readonly what: string;
  readonly where: string;
  readonly why: string;
  readonly how: string;
};
