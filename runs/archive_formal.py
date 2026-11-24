"""将此轮 DSW 训练已保存的模型和报告归档到同名 Git 分支。"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import tarfile
import tempfile
import time

BRANCH = "codex/formal-2024-2025-backtest-2026"
RUN = "runs/formal_2024_2025_bt2026_20261124_accept097_r2"
CUTOFFS = ("2025-12-31", "2026-02-28", "2026-04-30", "2026-06-30")
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "proya-dsw"]


def server_python(program, server_repo, *args):
    command = shlex.join(["python3", "-", str(Path(server_repo) / RUN), *args])
    return subprocess.check_output(
        [*SSH, command], input=program.encode(), timeout=30,
    )


def state(server_repo):
    return json.loads(server_python(
        """import json, os, sys
from pathlib import Path
root = Path(sys.argv[1])
def read(name):
    file = root / name
    return json.loads(file.read_text()) if file.exists() else {}
training = read("progress.json")
if training.get("state") == "running":
    try:
        os.kill(training["pid"], 0)
    except ProcessLookupError:
        training["state"] = "interrupted"
print(json.dumps({
    "training": training, "report": read("report_progress.json"),
    "saved": sorted(p.parent.name for p in root.glob("models/*/checkpoint.json")),
}))
""", server_repo))


def transfer(server_repo, checkout, names):
    remote = Path(server_repo) / RUN
    command = shlex.join(["tar", "-C", str(remote), "-cf", "-", "--", *names])
    destination = checkout / RUN
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryFile() as archive:
        subprocess.run([*SSH, command], stdout=archive, timeout=1800, check=True)
        archive.seek(0)
        with tarfile.open(fileobj=archive) as src:
            src.extractall(destination, filter="data")


def git(checkout, *args, check=True):
    return subprocess.run(["git", "-C", str(checkout), *args], check=check, timeout=1800)


def checkpoint_manifest(root, cutoff):
    folder = root / "models" / cutoff
    meta = json.loads((folder / "checkpoint.json").read_text())
    for part in meta["parts"]:
        with (folder / part["file"]).open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != part["sha256"]:
                raise ValueError(f"{cutoff} 恢复分片校验失败：{part['file']}")
    return meta


def publish(checkout, message):
    git(checkout, "add", "--", RUN)
    if git(checkout, "diff", "--cached", "--quiet", check=False).returncode:
        git(checkout, "commit", "-m", message)
    git(checkout, "push", "origin", f"HEAD:refs/heads/{BRANCH}")


def follow(checkout, server_repo):
    saved = set()
    last_state = None
    failures = 0
    cutoff_args = ",".join(CUTOFFS)
    while True:
        try:
            info = state(server_repo)
            for cutoff in CUTOFFS:
                if cutoff not in info["saved"] or cutoff in saved:
                    continue
                folder = f"models/{cutoff}"
                names = json.loads(server_python(
                    """import json, sys
from pathlib import Path
folder = Path(sys.argv[1]) / sys.argv[2]
manifest = json.loads((folder / "checkpoint.json").read_text())
print(json.dumps([sys.argv[2] + "/" + p["file"] for p in manifest["parts"]]))
""", server_repo, folder))
                transfer(server_repo, checkout, ["run_manifest.json", f"{folder}/checkpoint.json", *names])
                checkpoint_manifest(checkout / RUN, cutoff)
                version = CUTOFFS.index(cutoff) + 1
                publish(checkout, f"归档 V{version} 模型恢复文件")
                saved.add(cutoff)

            training = info["training"].get("state", "not_started")
            report = info["report"].get("state", "not_started")
            current = (training, info["training"].get("cutoff"), info["training"].get("stage"), report)
            if current != last_state:
                print(f"训练 {training} · {current[1]} · {current[2]} · 报告 {report}", flush=True)
                last_state = current
            if training in {"failed", "interrupted"} or report in {"complete", "failed"}:
                # 训练和报告进入终态后再复制可变的日志、指标及 HTML。
                names = json.loads(server_python(
                    """import json, sys
from pathlib import Path
root = Path(sys.argv[1])
cutoffs = sys.argv[2].split(",")
files = []
for p in root.rglob("*"):
    if not p.is_file() or p.is_symlink() or p.suffix in {".tmp", ".lock"}:
        continue
    relative = p.relative_to(root)
    if "checkpoint.pkl.gz.part" in p.name:
        continue
    if relative.parts[0] == "models" and relative.parts[1] not in cutoffs:
        continue
    files.append(str(relative))
print(json.dumps(sorted(files)))
""", server_repo, cutoff_args))
                transfer(server_repo, checkout, names)
                publish(checkout, "归档正式报告与固定和滚动回测结果" if report == "complete"
                        else "归档训练停止状态与已有诊断")
                return 0 if report == "complete" else 1
            failures = 0
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            failures += 1
            print(f"归档尝试未完成（{failures}/6）：{exc}", flush=True)
            if failures == 6:
                raise
        time.sleep(20)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkout", required=True, type=Path, help="位于指定分支提交的专用 Git 工作区")
    parser.add_argument("--server-repo", default="/mnt/workspace/proya-price")
    args = parser.parse_args()
    if not args.checkout.is_dir():
        raise SystemExit("找不到归档工作区")
    if subprocess.check_output(["git", "-C", str(args.checkout), "branch", "--show-current"], text=True).strip():
        raise SystemExit("请使用独立的 detached 工作区，避免归档操作占用日常分支")
    exit(follow(args.checkout.resolve(), args.server_repo))


if __name__ == "__main__":
    main()
