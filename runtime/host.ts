// The host bindings a compiled Tuff program can reach: the `process` stub
// (only `exit`) and the argument vector.
export interface Host {
  process: {
    exit(code: number): void;
  };
  args: string[];
  getExitCode(): number;
}

export function createHost(args: string[]): Host {
  let exitCode = 0;
  return {
    process: {
      exit(code: number) {
        exitCode = code;
      },
    },
    args: ["temp.exe", ...args],
    getExitCode() {
      return exitCode;
    },
  };
}