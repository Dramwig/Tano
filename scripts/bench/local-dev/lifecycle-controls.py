# SPDX-License-Identifier: Apache-2.0
"""Negative controls for the receipt checker. Only edit temporary copies."""
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory


BASE = Path(__file__).resolve().parents[3]
SCRIPT = Path("scripts/bench/local-dev/lifecycle-audit.mjs")
DATA = Path("docs/architecture/workbench/evidence/review/lifecycle")


def verify(root, should_pass):
    result = subprocess.run(["node", str(root / SCRIPT)], cwd=root, capture_output=True, timeout=30)
    if should_pass:
        result.check_returncode()
    elif result.returncode != 1 or b"ERR_ASSERTION" not in result.stderr:
        raise RuntimeError("Expected a rejected receipt")


def main():
    cases = [
        ("storage373.jsonl", 3, ["stored", "mail"], "0" * 64),
        ("storage373.jsonl", 1, ["denied"], 11),
        ("voice373.jsonl", 2, ["restored", "aborts"], 0),
        ("ipc373.json", 0, ["crossGroup"], 2673),
        ("actions376.jsonl", None, ["duringOff", 0, 2], "invalid_args"),
        ("surface379.jsonl", 1, ["retiredTools", 0], "different.tool"),
        ("surface379.jsonl", 48, ["renewal", "generation"], 1),
        ("restart379.jsonl", 0, ["dataHash"], "0" * 64),
    ]
    with TemporaryDirectory(prefix="tano-receipts-") as temp:
        root = Path(temp)
        (root / SCRIPT).parent.mkdir(parents=True)
        shutil.copyfile(BASE / SCRIPT, root / SCRIPT)
        (root / DATA).mkdir(parents=True)
        for source in (BASE / DATA).glob("*.json*"):
            shutil.copyfile(source, root / DATA / source.name)
        verify(root, True)
        for name, index, fields, value in cases:
            file = root / DATA / name
            raw = file.read_bytes()
            records = list(map(json.loads, raw.splitlines())) if name.endswith(".jsonl") else [json.loads(raw)]
            item = records[index] if index is not None else next(row for row in records if row.get("duringOff"))
            for part in fields[:-1]:
                item = item[part]
            item[fields[-1]] = value
            file.write_text("\n".join(map(json.dumps, records)), encoding="utf-8")
            verify(root, False)
            file.write_bytes(raw)
        verify(root, True)
        print(json.dumps({"unchangedAccepted": 2, "mutationsRejected": len(cases)}))


if __name__ == "__main__":
    main()
