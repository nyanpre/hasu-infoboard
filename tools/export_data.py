#!/usr/bin/env python3
"""hasu_events.json から公開用 data/events.json を生成する。

元データ (既定): <repoの親>/x-discord-watcher/hasu_events.json
出力    (既定): <repo>/data/events.json

公開JSONには表示に必要な項目だけをホワイトリストで含める
(series / account などの内部項目は含めない)。

使い方:
  python3 tools/export_data.py           # 生成のみ
  python3 tools/export_data.py --push    # 生成 + 変更があれば commit して push
  python3 tools/export_data.py --source PATH --output PATH
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = REPO_ROOT.parent / "x-discord-watcher" / "hasu_events.json"
DEFAULT_OUTPUT = REPO_ROOT / "data" / "events.json"

EVENT_FIELDS = [
    "name", "category", "event_date", "event_end", "time", "venue",
    "apply_start", "apply_deadline", "status", "url", "body",
]
PHASE_FIELDS = ["label", "kind", "apply_start", "apply_deadline"]


def convert(events):
    if not isinstance(events, list):
        raise ValueError("元データは配列である必要があります")
    out = []
    for e in events:
        if not isinstance(e, dict) or not e.get("name"):
            continue
        item = {k: e.get(k) for k in EVENT_FIELDS}
        phases = []
        for p in e.get("phases") or []:
            if isinstance(p, dict):
                phases.append({k: p.get(k) for k in PHASE_FIELDS})
        if phases:
            item["phases"] = phases
        out.append(item)
    out.sort(key=lambda x: (x.get("event_date") or "9999-12-31", x["name"]))
    return out


def git(*args, check=True):
    return subprocess.run(
        ["git", "-C", str(REPO_ROOT), *args],
        check=check, capture_output=True, text=True,
    )


def commit_and_push(output: Path):
    try:
        rel = output.resolve().relative_to(REPO_ROOT)
    except ValueError:
        print(f"--push はリポジトリ内の出力のみ対応です: {output}", file=sys.stderr)
        return 1
    staged = git("diff", "--cached", "--name-only").stdout.split()
    others = [p for p in staged if p != str(rel)]
    if others:
        print(f"他のファイルがステージ済みのため push を中止します: {others}", file=sys.stderr)
        return 1
    git("add", "--", str(rel))
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        print("data/events.json に変更なし。commit/push はしません。")
        return 0
    git("commit", "-m", "蓮ノ空データ更新 (data/events.json)", "--", str(rel))
    git("push", "origin", "HEAD")
    print("commit して push しました。GitHub Pages へ自動デプロイされます。")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    ap.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    ap.add_argument("--push", action="store_true",
                    help="生成後、変更があれば data/events.json だけ commit して push する")
    args = ap.parse_args()

    if not args.source.exists():
        print(f"元データが見つかりません: {args.source}", file=sys.stderr)
        return 1
    events = convert(json.loads(args.source.read_text(encoding="utf-8")))
    if not events:
        print("変換結果が0件のため書き込みません。", file=sys.stderr)
        return 1
    args.output.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(events, ensure_ascii=False, indent=2) + "\n"
    changed = not args.output.exists() or args.output.read_text(encoding="utf-8") != text
    if changed:
        args.output.write_text(text, encoding="utf-8")
    print(f"{args.output}: {len(events)}件 ({'更新' if changed else '変更なし'})")
    if args.push:
        return commit_and_push(args.output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
