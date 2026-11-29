"""Differential test of the self-hosted solver against the Rust one.

usage: python diff_solver.py <tuffc> <solvemain-exe> [N]

Generates N random problems (facts + goal over a few variables, with disjunctions and
occasionally tiny fuel) and compares the verdicts of `tuffc solve` and the Tuff solver."""
import os, random, subprocess, sys, tempfile

def atom(rng, nvars):
    terms = []
    for v in range(nvars):
        if rng.randrange(3):
            k = rng.randrange(-3, 4)
            if k:
                terms.append(f"{k}:{v}")
    return f"(le {rng.randrange(-6, 7)} {' '.join(terms)})".replace("  ", " ").replace(" )", ")")

def formula(rng, nvars, depth):
    if depth == 0 or rng.randrange(3) == 0:
        r = rng.randrange(12)
        if r == 0:
            return "true"
        if r == 1:
            return "false"
        return atom(rng, nvars)
    op = "and" if rng.randrange(2) else "or"
    n = rng.randrange(2, 4)
    return f"({op} {' '.join(formula(rng, nvars, depth - 1) for _ in range(n))})"

def run(cmd):
    r = subprocess.run(cmd, capture_output=True)
    return r.stdout.decode("utf-8", "replace").strip()

def main():
    tuffc, exe = sys.argv[1], sys.argv[2]
    n = int(sys.argv[3]) if len(sys.argv) > 3 else 500
    rng = random.Random(11)
    tmp = tempfile.mkdtemp()
    path = os.path.join(tmp, "p.txt")
    bad = 0
    counts = {}
    for i in range(n):
        nvars = rng.randrange(1, 5)
        lines = []
        fuel = rng.choice([100000, 100000, 100000, 3, 12, 40])
        lines.append(f"fuel {fuel}")
        for _ in range(rng.randrange(0, 5)):
            lines.append("fact " + formula(rng, nvars, 2))
        # box constraints keep problems bounded, as the checker's range facts do
        for v in range(nvars):
            if rng.randrange(2):
                lines.append(f"fact (and (le -5 -1:{v}) (le -5 1:{v}))")
        lines.append("goal " + formula(rng, nvars, 2))
        with open(path, "w") as fh:
            fh.write("\n".join(lines) + "\n")
        a, b = run([tuffc, "solve", path]), run([exe, path])
        counts[a] = counts.get(a, 0) + 1
        if a != b:
            bad += 1
            if bad <= 5:
                print(f"MISMATCH on problem {i}: rust={a} tuff={b}\n" + "\n".join(lines))
    print(f"{n} problems, {bad} mismatches, verdicts {counts}")
    sys.exit(1 if bad else 0)

main()
