# SPDX-License-Identifier: Apache-2.0
"""Crash a disposable QEMU guest, never the host or an existing disk."""
import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
import threading

HERE = Path(__file__).resolve().parent
STORE = HERE.parents[3] / "crates/tano-native/src/profiles/mod.rs"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(root, module, profiles):
    # Extract the entire storage engine, excluding the Tauri IPC entry.
    # Refuse to run if a boundary disappears or becomes ambiguous.
    text = STORE.read_text(encoding="utf8")
    prefix, split, _ = text.partition("pub(crate) fn selection(")
    if not split:
        raise ValueError("missing store boundary")
    for start, replacement in [
        ("use tauri::{Emitter, Webview};", ""),
        ("tmp.as_file().sync_all()", "checkpoint(path, 0);\n    tmp.as_file().sync_all()"),
        ("#[cfg(test)]\n    tests::restart::checkpoint(path, false);", "checkpoint(path, 1);"),
        ("#[cfg(test)]\n    tests::restart::checkpoint(path, true);", "checkpoint(path, 2);"),
        ("    Ok(())\n}\n\nstruct Store", "    checkpoint(path, 3);\n    Ok(())\n}\n\nstruct Store"),
    ]:
        if prefix.count(start) != 1:
            raise ValueError("unexpected hook count: " + start)
        prefix = prefix.replace(start, replacement)
    (root / "src").mkdir()
    (root / "src/profiles.json").write_bytes(profiles)
    source = root / "src/main.rs"
    source.write_text(prefix + (HERE / "guest.rs").read_text(encoding="utf8"), encoding="utf8")
    (root / "Cargo.toml").write_text("""
[package]
name = "profile-power"
version = "0.0.0"
edition = "2021"
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
tempfile = "3"
""", encoding="utf8")
    target = "x86_64-unknown-linux-gnu"
    subprocess.run(["cargo", "build", "--quiet", "--offline", "--release", "--target", target], cwd=root, check=True,
                   env={**os.environ, "CARGO_TARGET_DIR": str(root / "target"),
                        "RUSTFLAGS": "-C target-feature=+crt-static"})
    tree = root / "ram"
    for folder in ("bin", "dev", "sys", "proc", "data"):
        (tree / folder).mkdir(parents=True)
    shutil.copy(shutil.which("busybox"), tree / "bin/busybox")
    shutil.copy(root / "target" / target / "release/profile-power", tree / "bin/probe")
    shutil.copy(module, tree / "virtio_blk.ko")
    init = tree / "init"
    init.write_text("""#!/bin/busybox sh
set -eu
/bin/busybox --install -s /bin
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
insmod /virtio_blk.ko
mount -t ext4 /dev/vda /data
/bin/probe "$1" "$2"
umount /data
poweroff -f
""", encoding="ascii")
    init.chmod(0o755)
    files = sorted(str(p.relative_to(tree)) for p in tree.rglob("*"))
    with (root / "initrd").open("xb") as output:
        subprocess.run(["cpio", "--quiet", "-o", "-H", "newc"], cwd=tree,
                       input=("\n".join(files) + "\n").encode(), stdout=output, check=True)
    return {"store": digest(STORE), "guest": digest(source), "lock": digest(root / "Cargo.lock"),
            "probe": digest(tree / "bin/probe")}


def boot(args, root, disk, mode, case):
    command = ["qemu-system-x86_64", "-nodefaults", "-no-reboot", "-display", "none",
               "-serial", "stdio", "-nic", "none", "-m", "384", "-cpu", "max",
               "-machine", "pc,accel=tcg", "-kernel", args.kernel, "-initrd", root / "initrd",
               "-append", f"console=ttyS0 panic=1 loglevel=3 -- {mode} {case}",
               "-drive", f"file={disk.name},format=raw,if=virtio,cache=none"]
    if args.bios:
        command += ["-bios", args.bios]
    if args.roms:
        command += ["-L", args.roms]
    with subprocess.Popen(command, cwd=root, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        timer = threading.Timer(60, proc.kill)
        timer.start()
        transcript = []
        try:
            for raw in proc.stdout:
                line = raw.decode(errors="replace").strip()
                transcript.append(line)
                if mode == "writer" and line == f"TANO_CUT {case % args.steps}":
                    proc.kill()
                    if proc.wait() == -9:
                        return
            if mode == "reader" and proc.wait() == 0:
                for line in transcript:
                    match = re.fullmatch(fr"TANO_OK {case} (true|false) ([a-f0-9]{{64}})", line)
                    if match:
                        return {"case": case, "committed": match[1] == "true", "head": match[2]}
            raise RuntimeError((mode, case, transcript[-25:]))
        finally:
            timer.cancel()
            if proc.poll() is None:
                proc.kill()


def recovery_needed(path):
    with path.open("rb") as raw:
        raw.seek(1024)
        block = raw.read(1024)
    if block[56:58] != b"\x53\xef":
        raise ValueError("not ext4")
    return bool(struct.unpack_from("<I", block, 96)[0] & 4)


def exercise(args, root, case):
    disk = root / f"case-{case}.raw"
    with disk.open("xb") as output:
        output.truncate(64 * 1024 * 1024)
    subprocess.run(["mkfs.ext4", "-q", "-F", disk], check=True)
    if recovery_needed(disk):
        raise RuntimeError("unclean baseline")
    boot(args, root, disk, "writer", case)
    if not recovery_needed(disk):
        raise RuntimeError("guest did not leave an unclean journal")
    result = boot(args, root, disk, "reader", case)
    if recovery_needed(disk):
        raise RuntimeError("recovery did not cleanly unmount")
    return {**result, "dirtyAfterKill": True, "cleanAfterRecovery": True}


def main():
    parser = argparse.ArgumentParser()
    for key in ("kernel", "module", "bios", "roms"):
        parser.add_argument("--" + key, type=lambda p: Path(p).resolve(strict=True),
                            required=key in ("kernel", "module"))
    parser.add_argument("--jobs", type=int, default=2, choices=range(1, 5))
    parser.add_argument("--case", type=int)
    parser.add_argument("--profiles", type=Path, help="composition-upgrade.mjs --profiles output")
    args = parser.parse_args()
    profiles = args.profiles.read_bytes() if args.profiles else b'{"profiles":[]}'
    args.steps = 12 if args.profiles else 16
    count = 32
    if args.profiles:
        data = json.loads(profiles)
        scenarios = ["session", "empty", "manual", "disabled", "domain-change"]
        if data["channel"] == "dev":
            scenarios += ["explicit-off", "explicit-on"]
        if data["channel"] not in ("dev", "stable") or [p["scenario"] for p in data["profiles"]] != scenarios:
            parser.error("incomplete upgrade matrix")
        count = len(scenarios) * args.steps
    if args.case is not None and args.case not in range(count):
        parser.error("invalid case")
    with tempfile.TemporaryDirectory(prefix="tano-power-") as directory:
        root = Path(directory)
        version = subprocess.check_output(["qemu-system-x86_64", "--version"], text=True).splitlines()[0]
        print(json.dumps({"qemu": version, "kernel": digest(args.kernel), "module": digest(args.module),
                          "profiles": hashlib.sha256(profiles).hexdigest() if args.profiles else None,
                          "runner": digest(Path(__file__)), **build(root, args.module, profiles)}), flush=True)
        cases = range(count) if args.case is None else [args.case]
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs) as pool:
            for result in pool.map(lambda c: exercise(args, root, c), cases):
                print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
