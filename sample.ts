// Generated TypeScript from a Tuff program — edit the .tuff source, not this file.
/* eslint-disable @typescript-eslint/no-unused-vars, no-useless-assignment, no-constant-binary-expression, no-constant-condition */
interface ProcessStub {
  exit(code: number): void;
}

let $exitCode = 0;
const $hostProcess: ProcessStub = {
  exit(code: number) {
    $exitCode = code;
  },
};
const $hostArgs: string[] = ["temp.exe", ...process.argv.slice(2)];
const $programValue: unknown = ((process: ProcessStub, args: string[]) => {
interface Point { $struct: string, x: number, y: number }
interface Box<T> { $struct: string, value: T }



function scale(p: Point, k: number) { return { $struct : "Point", x : p.x * k, y : p.y * k }; }
function Counter() { // eslint-disable-next-line prefer-const
let n = 0;
function bump() { return (function () { return n = n + 1; }()); }
function get() { return n; }

return { get bump() { return bump }, get get() { return get } }; }
const origin = { $struct : "Point", x : 3, y : 4 };
const scaled = scale(origin, 2);
const label = "tuff";
const boxed = { $struct : "Box", value : 4 };
const counter = Counter();
counter.bump();
// eslint-disable-next-line prefer-const
let total = scaled.x + scaled.y + boxed.value;
while (total < 20) { { total = total + 1; } }
const checks = true && typeof label === "string" && Number.isInteger(counter.get());
const verdict = (function () { const $match = checks; if ($match === true) return 0; return 1; }());
return verdict;
})($hostProcess, $hostArgs);
const $finalValue: unknown =
  $programValue === undefined ? $exitCode : $programValue;
if (typeof $finalValue === "boolean") {
  process.exit($finalValue ? 1 : 0);
}
if (typeof $finalValue === "number" && Number.isInteger($finalValue)) {
  process.exit($finalValue);
}
console.error(
  "The Tuff program's value must be a finite integer, but it evaluated to " +
    (typeof $finalValue === "number"
      ? String($finalValue)
      : "a value of type " + typeof $finalValue)
);
process.exit(1);
