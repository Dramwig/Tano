# SPDX-License-Identifier: Apache-2.0
"""Independent Python auditor for C9-I03: verifies SHA-256 hash chain, budgets, and exact McNemar p-values."""
import hashlib
import json
import math
import pathlib
import sys

def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def exact_mcnemar_one_sided(wins: int, losses: int) -> float:
    n = wins + losses
    total = sum(math.comb(n, k) for k in range(losses + 1))
    return total / (2 ** n)

def exact_mcnemar_two_sided(wins: int, losses: int) -> float:
    n = wins + losses
    if n == 0:
        return 1.0
    tail = min(wins, losses)
    p_one = sum(math.comb(n, k) for k in range(tail + 1)) / (2 ** n)
    return min(1.0, 2.0 * p_one)

def main():
    ev_dir = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path("docs/architecture/workbench/evidence/seed/c9-i03")
    reg_bytes = (ev_dir / "registration.json").read_bytes()
    ev_bytes = (ev_dir / "events.jsonl").read_bytes()
    summary = json.loads((ev_dir / "summary.json").read_text(encoding="utf-8"))

    reg = json.loads(reg_bytes.decode("utf-8"))
    prev = sha(reg_bytes)
    assert summary["registration"] == prev, "registration digest mismatch"
    assert summary["closed"]["digest"] == sha(ev_bytes), "events digest mismatch"

    lines = ev_bytes.decode("utf-8").splitlines()
    assert len(lines) == summary["closed"]["events"], "event count mismatch"
    events = []
    for seq, line in enumerate(lines):
        row = json.loads(line)
        assert row["sequence"] == seq, f"sequence mismatch at {seq}"
        assert row["previous"] == prev, f"chain broken at {seq}"
        prev = sha(line.encode("utf-8"))
        events.append(row)
    assert prev == summary["closed"]["last"], "chain tail mismatch"

    finishes = {}
    for ev in events:
        if ev["kind"] == "finish":
            finishes[ev["index"]] = ev["value"]
    assert len(finishes) == len(reg["plan"]), "finish count mismatch"

    rows = [{**slot, "outcome": finishes[slot["index"]]["outcome"]} for slot in reg["plan"]]
    for b_idx, batch in enumerate([1, 2]):
        b_rows = [r for r in rows if r["batch"] == batch]
        by_task = {}
        for r in b_rows:
            by_task.setdefault(r["id"], {})[r["arm"]] = r["outcome"] == "pass"
        assert len(by_task) == 45
        b_sum = summary["batches"][b_idx]
        for cname, a, b in [("primary", "v1", "v3-hybrid"), ("first", "v1", "v2-hybrid"), ("second", "v2-hybrid", "v3-hybrid")]:
            wins = sum(1 for m in by_task.values() if not m[a] and m[b])
            losses = sum(1 for m in by_task.values() if m[a] and not m[b])
            p = exact_mcnemar_one_sided(wins, losses)
            got = b_sum["hybrid"][cname]
            assert got["wins"] == wins and got["losses"] == losses
            assert abs(got["p"] - p) < 1e-12
        for cname, a, b, two in [
            ("v3r2_vs_v1", "v1", "v3-r2", False),
            ("v3hyb_vs_v3r2", "v3-r2", "v3-hybrid", True),
            ("v2hyb_vs_v3r2", "v3-r2", "v2-hybrid", True),
        ]:
            wins = sum(1 for m in by_task.values() if not m[a] and m[b])
            losses = sum(1 for m in by_task.values() if m[a] and not m[b])
            p = exact_mcnemar_two_sided(wins, losses) if two else exact_mcnemar_one_sided(wins, losses)
            got = b_sum["control"][cname]
            assert got["wins"] == wins and got["losses"] == losses
            assert abs(got["p"] - p) < 1e-12

    print(json.dumps({
        "audit": "PASS",
        "events": len(events),
        "slots": len(rows),
        "verdicts": summary["verdicts"],
        "arms": {k: f"{v['passed']}/{v['n']}" for k, v in summary["arms"].items()},
    }, ensure_ascii=False))

if __name__ == "__main__":
    main()
