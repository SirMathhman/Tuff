"""Differential test of the self-hosted lexer against the Rust one.

usage: python diff_lexer.py <tuffc> <lexdump-exe> [--fuzz N]

Compares `tuffc dump-tokens F` with `lexdump F` for every .tuff file under tuffc/tests/spec,
the examples, the selfhost sources, and N mutated variants of each (default 5)."""
import os, random, subprocess, sys, tempfile

def run(cmd):
    r = subprocess.run(cmd, capture_output=True)
    text = r.stdout.decode("utf-8", "replace")
    lines = text.splitlines()
    if os.environ.get("DIFF_SORT"):
        lines = sorted(set(lines))
    return r.returncode, "\n".join(lines) + "\n"

def main():
    tuffc, lexdump = sys.argv[1], sys.argv[2]
    rounds = 5
    if "--fuzz" in sys.argv:
        rounds = int(sys.argv[sys.argv.index("--fuzz") + 1])
    here = os.path.dirname(os.path.abspath(__file__))
    repo = os.path.normpath(os.path.join(here, "..", ".."))
    files = []
    for top in ("tuffc/tests/spec", "examples", "selfhost/common"):
        for root, _, names in os.walk(os.path.join(repo, top)):
            files += [os.path.join(root, n) for n in names if n.endswith(".tuff")]
    files.sort()
    rng = random.Random(7)
    alphabet = list("(){}[];:,.=<>!&|*+-/%\"'#abcxyzI320 \n_\\")
    tmp = tempfile.mkdtemp()
    bad = 0
    checked = 0
    for f in files:
        try:
            src = open(f, encoding="utf-8", newline="").read()
        except UnicodeDecodeError:
            continue
        variants = [src]
        for _ in range(rounds):
            chars = list(src)
            for _ in range(1 + rng.randrange(3)):
                if not chars:
                    break
                i = rng.randrange(len(chars))
                k = rng.randrange(3)
                if k == 0:
                    del chars[i]
                elif k == 1:
                    chars.insert(i, rng.choice(alphabet))
                else:
                    chars[i] = rng.choice(alphabet)
            variants.append("".join(chars))
        for n, v in enumerate(variants):
            p = os.path.join(tmp, "case.tuff")
            with open(p, "w", encoding="utf-8", newline="") as fh:
                fh.write(v)
            ra = run([tuffc, os.environ.get("DIFF_CMD", "dump-tokens"), p])
            rb = run([lexdump, p])
            checked += 1
            if ra[1] != rb[1]:
                bad += 1
                if bad <= 5:
                    la, lb = ra[1].splitlines(), rb[1].splitlines()
                    for x, y in zip(la, lb):
                        if x != y:
                            print(f"MISMATCH {f} variant {n}:\n  rust: {x}\n  tuff: {y}")
                            break
                    else:
                        print(f"MISMATCH {f} variant {n}: lengths {len(la)} vs {len(lb)}")
    print(f"{checked} inputs, {bad} mismatches")
    sys.exit(1 if bad else 0)

main()
